import type { HooksConfig, Settings } from '../config/settings.js';
import { errorMessage, isAbortError } from '../core/errors.js';
import { compactedSummaryMessage } from '../core/messages.js';
import type { ChatRequest, ContentBlock, Message, Provider, StopReason, ToolSpec, Usage } from '../core/types.js';
import { emptyUsage } from '../core/types.js';
import type { HookRunner } from '../hooks/runner.js';
import type { ApprovalResponse, Approver, PermissionEngine, PermissionRequest } from '../permissions/engine.js';
import type { SessionStore } from '../session/store.js';
import type { BackgroundTaskManager } from '../tasks/background.js';
import type { FileStateTracker } from '../tools/file-state.js';
import type {
  SubagentRequest,
  TodoItem,
  TodoList,
  Tool,
  ToolContext,
  ToolRegistry,
  ToolResult,
} from '../tools/types.js';
import { compactConversation } from './compaction.js';
import { estimateConversationTokens, estimateMessageTokens, microcompact } from './context.js';

export type AgentEvent =
  | { type: 'turn_start'; turn: number }
  | { type: 'text_delta'; text: string }
  | { type: 'thinking_delta'; text: string }
  | { type: 'message'; message: Message; stopReason: StopReason; usage: Usage }
  | { type: 'tool_start'; id: string; name: string; input: unknown; summary: string }
  | { type: 'permission_request'; id: string; name: string; summary: string; reason?: string }
  | { type: 'tool_end'; id: string; name: string; result: ToolResult; durationMs: number; denied?: boolean }
  | { type: 'todos'; todos: TodoItem[] }
  | { type: 'compact'; summary: string; dropped: number; usage?: Usage }
  | { type: 'notice'; level: 'info' | 'warn' | 'error'; text: string }
  | { type: 'done'; reason: 'completed' | 'max_turns' | 'aborted' | 'error'; turns: number };

export type SubagentRunner = (req: SubagentRequest) => Promise<ToolResult>;

export interface LoopConfig {
  provider: Provider;
  model: string;
  system: string;
  registry: ToolRegistry;
  permissions: PermissionEngine;
  hooks: HookRunner;
  approver: Approver;
  /** null 表示不落盘（子代理） */
  session: SessionStore | null;
  settings: Settings;
  cwd: string;
  sessionId: string;
  fileState: FileStateTracker;
  todos: TodoList;
  spawnSubagent?: SubagentRunner | null;
  contextWindow: number;
  maxTokens?: number;
  temperature?: number;
  maxTurns: number;
  autoCompact: boolean;
  signal?: AbortSignal;
  background?: BackgroundTaskManager;
}

type ToolUseBlock = Extract<ContentBlock, { type: 'tool_use' }>;

interface ToolOutcome {
  block: ContentBlock;
  aborted?: boolean;
}

function toolErrorBlock(id: string, msg: string): ContentBlock {
  return { type: 'tool_result', tool_use_id: id, content: msg, is_error: true };
}

/**
 * Agent turn 状态机：
 * 上下文检查/压缩 → 调用模型 → 落盘 assistant 消息 → 执行工具 → 落盘 tool 结果 → 下一轮。
 */
export async function* runAgentLoop(history: Message[], cfg: LoopConfig): AsyncGenerator<AgentEvent> {
  const specs: ToolSpec[] = cfg.registry.specs();
  let turn = 0;

  while (turn < cfg.maxTurns) {
    if (cfg.signal?.aborted) {
      yield { type: 'done', reason: 'aborted', turns: turn };
      return;
    }
    turn++;

    // ---- 上下文管理：micro-compact → full compact ----
    if (cfg.autoCompact) {
      try {
        const threshold = cfg.contextWindow * 0.8;
        // 仅当对话历史本身也占到阈值的一半以上时才压缩，避免“系统提示+工具定义”开销在小窗口下误触发
        const historyFloor = Math.max(600, threshold * 0.5);
        let est = estimateConversationTokens(cfg.system, history, specs);
        let historyEst = estimateConversationTokens('', history, []);
        if (est > threshold && historyEst > historyFloor) {
          const mc = microcompact(history);
          if (mc.cleared > 0) {
            history.splice(0, history.length, ...mc.messages);
            yield { type: 'notice', level: 'info', text: `已清理 ${mc.cleared} 条较早的工具结果以节省上下文。` };
            est = estimateConversationTokens(cfg.system, history, specs);
            historyEst = estimateConversationTokens('', history, []);
          }
          if (est > threshold && historyEst > historyFloor && history.length > 2) {
            yield { type: 'notice', level: 'info', text: '上下文接近上限，正在压缩历史…' };
            const res = await compactConversation({
              messages: history,
              provider: cfg.provider,
              model: cfg.model,
              contextWindow: cfg.contextWindow,
              signal: cfg.signal,
              maxTokens: Math.min(4096, cfg.maxTokens ?? 4096),
            });
            const summaryMsg = compactedSummaryMessage(res.summary);
            history.splice(0, history.length, summaryMsg, ...res.kept);
            cfg.session?.appendCompact(res.summary, res.kept, res.dropped);
            if (res.usage.inputTokens > 0 || res.usage.outputTokens > 0) cfg.session?.appendUsage(res.usage);
            yield { type: 'compact', summary: res.summary, dropped: res.dropped, usage: res.usage };
          }
        }
      } catch (err) {
        if (isAbortError(err) || cfg.signal?.aborted) {
          yield { type: 'done', reason: 'aborted', turns: turn };
          return;
        }
        yield { type: 'notice', level: 'warn', text: `自动压缩失败：${errorMessage(err)}` };
      }
    }

    yield { type: 'turn_start', turn };

    // ---- 调用模型 ----
    let assistant: Message | null = null;
    let stopReason: StopReason = 'end_turn';
    let rawUsage: Usage = emptyUsage();
    const inputEstimate = estimateConversationTokens(cfg.system, history, specs);
    const request: ChatRequest = {
      model: cfg.model,
      system: cfg.system,
      messages: history,
      tools: specs,
      maxTokens: cfg.maxTokens,
      temperature: cfg.temperature,
      signal: cfg.signal,
    };
    try {
      for await (const ev of cfg.provider.stream(request)) {
        if (ev.type === 'text_delta') yield { type: 'text_delta', text: ev.text };
        else if (ev.type === 'thinking_delta') yield { type: 'thinking_delta', text: ev.text };
        else if (ev.type === 'done') {
          assistant = ev.message;
          stopReason = ev.stopReason;
          rawUsage = ev.usage;
        }
      }
    } catch (err) {
      if (isAbortError(err) || cfg.signal?.aborted) {
        yield { type: 'notice', level: 'info', text: '已中断。' };
        yield { type: 'done', reason: 'aborted', turns: turn };
        return;
      }
      yield { type: 'notice', level: 'error', text: errorMessage(err) };
      yield { type: 'done', reason: 'error', turns: turn };
      return;
    }

    if (!assistant) {
      yield { type: 'notice', level: 'error', text: '模型没有返回任何内容。' };
      yield { type: 'done', reason: 'error', turns: turn };
      return;
    }

    // usage 归一化（缺失字段用本地估算兜底）
    const usage: Usage = { ...rawUsage };
    if (usage.inputTokens <= 0) usage.inputTokens = inputEstimate;
    if (usage.outputTokens <= 0) usage.outputTokens = estimateMessageTokens(assistant);

    history.push(assistant);
    cfg.session?.appendMessage(assistant, usage);
    yield { type: 'message', message: assistant, stopReason, usage };

    const toolUses = assistant.content.filter((b): b is ToolUseBlock => b.type === 'tool_use');

    if (stopReason === 'refusal') {
      yield { type: 'notice', level: 'warn', text: '模型拒绝了该请求（refusal），已停止执行。' };
      yield { type: 'done', reason: 'completed', turns: turn };
      return;
    }

    if (toolUses.length === 0) {
      if (stopReason === 'max_tokens') {
        yield { type: 'notice', level: 'warn', text: '回复达到 max_tokens 上限，内容可能被截断。' };
      }
      yield* fireStopHook(cfg);
      yield { type: 'done', reason: 'completed', turns: turn };
      return;
    }

    // ---- 执行工具（只读 / concurrencySafe 且已放行的调用并发执行，其余串行） ----
    const resultBlocks: ContentBlock[] = [];
    let aborted = false;
    for (let i = 0; i < toolUses.length; i++) {
      const tu = toolUses[i]!;
      if (aborted || cfg.signal?.aborted) {
        resultBlocks.push(toolErrorBlock(tu.id, 'Interrupted by user'));
        aborted = true;
        continue;
      }
      if (stopReason === 'max_tokens') {
        // 参数可能被截断：不执行，回错误让模型重试
        const msg = '工具调用参数因达到 max_tokens 上限而被截断，未执行。请缩小单次输出或重试。';
        const summary = safeSummary(cfg.registry.get(tu.name), tu.input, tu.name);
        yield { type: 'tool_start', id: tu.id, name: tu.name, input: tu.input, summary };
        yield { type: 'tool_end', id: tu.id, name: tu.name, result: { content: msg, isError: true }, durationMs: 0 };
        resultBlocks.push(toolErrorBlock(tu.id, msg));
        continue;
      }
      if (isParallelSafe(tu, cfg)) {
        const batch: ToolUseBlock[] = [tu];
        while (i + 1 < toolUses.length && isParallelSafe(toolUses[i + 1]!, cfg)) {
          i++;
          batch.push(toolUses[i]!);
        }
        if (batch.length > 1) {
          // 并发执行批次；事件在全部完成后按原工具顺序回放，结果也按原顺序回填
          const collected = await Promise.all(batch.map((b) => collectToolEvents(executeToolUse(b, cfg))));
          for (const item of collected) {
            for (const ev of item.events) yield ev;
            resultBlocks.push(item.outcome.block);
            if (item.outcome.aborted || cfg.signal?.aborted) aborted = true;
          }
          continue;
        }
      }
      const outcome = yield* executeToolUse(tu, cfg);
      resultBlocks.push(outcome.block);
      if (outcome.aborted || cfg.signal?.aborted) aborted = true;
    }

    const resultMsg: Message = { role: 'user', content: resultBlocks };
    history.push(resultMsg);
    cfg.session?.appendMessage(resultMsg);

    if (aborted) {
      yield { type: 'done', reason: 'aborted', turns: turn };
      return;
    }
  }

  yield { type: 'notice', level: 'warn', text: `已达到最大轮数（${cfg.maxTurns}），停止执行。` };
  yield { type: 'done', reason: 'max_turns', turns: turn };
}

function safeSummary(tool: Tool | undefined, input: unknown, fallback: string): string {
  let summary = '';
  try {
    summary = tool?.formatSummary?.(input) ?? '';
  } catch {
    summary = '';
  }
  if (!summary) {
    try {
      summary = JSON.stringify(input ?? {}).slice(0, 120);
    } catch {
      summary = fallback;
    }
  }
  if (summary.length > 200) summary = `${summary.slice(0, 197)}…`;
  return summary;
}

/** 是否可与其他只读调用并发执行：工具存在、只读且并发安全、校验通过、权限直接放行（不产生审批） */
function isParallelSafe(tu: ToolUseBlock, cfg: LoopConfig): boolean {
  if (tu.rawArguments !== undefined) return false;
  const tool = cfg.registry.get(tu.name);
  if (!tool?.readOnly || !tool.concurrencySafe) return false;
  const validation = tool.validate(tu.input);
  if (!validation.ok) return false;
  let paths: string[] = [];
  try {
    paths = tool.getPaths?.(validation.value) ?? [];
  } catch {
    return false;
  }
  let resource: string | undefined;
  try {
    resource = tool.getResource?.(validation.value);
  } catch {
    resource = undefined;
  }
  const decision = cfg.permissions.check({
    toolName: tool.name,
    input: validation.value,
    summary: '',
    readOnly: tool.readOnly,
    resource,
    paths,
  });
  return decision.behavior === 'allow';
}

/** 驱动 executeToolUse 直到结束，收集事件与返回值（并发批次用） */
async function collectToolEvents(
  gen: AsyncGenerator<AgentEvent, ToolOutcome>,
): Promise<{ events: AgentEvent[]; outcome: ToolOutcome }> {
  const events: AgentEvent[] = [];
  let step = await gen.next();
  while (!step.done) {
    events.push(step.value);
    step = await gen.next();
  }
  return { events, outcome: step.value };
}

async function* executeToolUse(tu: ToolUseBlock, cfg: LoopConfig): AsyncGenerator<AgentEvent, ToolOutcome> {
  const tool = cfg.registry.get(tu.name);
  const summary = safeSummary(tool, tu.input, tu.name);
  yield { type: 'tool_start', id: tu.id, name: tu.name, input: tu.input, summary };

  const fail = (msg: string, denied = false): { event: AgentEvent; outcome: ToolOutcome } => ({
    event: {
      type: 'tool_end',
      id: tu.id,
      name: tu.name,
      result: { content: msg, isError: true },
      durationMs: 0,
      ...(denied ? { denied: true } : {}),
    },
    outcome: { block: toolErrorBlock(tu.id, msg) },
  });

  if (cfg.signal?.aborted) {
    const f = fail('Interrupted by user');
    yield f.event;
    return { block: f.outcome.block, aborted: true };
  }

  if (!tool) {
    const f = fail(`未知工具 "${tu.name}"。可用工具：${cfg.registry.names().join(', ')}`);
    yield f.event;
    return f.outcome;
  }

  // 1. 非法 JSON 参数（来自适配器的 rawArguments）
  if (tu.rawArguments !== undefined) {
    const f = fail(`InputValidationError: 工具参数不是合法的 JSON 对象：${tu.rawArguments.slice(0, 300)}`);
    yield f.event;
    return f.outcome;
  }

  // 2. zod 校验
  const validation = tool.validate(tu.input);
  if (!validation.ok) {
    const f = fail(`工具 ${tool.name} 的输入无效（未执行）：${validation.error}`);
    yield f.event;
    return f.outcome;
  }
  const input = validation.value;

  // 3. PreToolUse hook
  const pre = await cfg.hooks.run(
    'PreToolUse',
    { session_id: cfg.sessionId, tool_name: tool.name, tool_input: input },
    cfg.signal,
  );
  for (const n of pre.notices) yield { type: 'notice', level: 'warn', text: n };
  if (pre.blocked) {
    const f = fail(`已被 PreToolUse hook 阻断：${pre.reason ?? '未提供原因'}`);
    yield f.event;
    return f.outcome;
  }
  if (cfg.signal?.aborted) {
    const f = fail('Interrupted by user');
    yield f.event;
    return { block: f.outcome.block, aborted: true };
  }

  // 4. 权限判定
  let resource: string | undefined;
  let paths: string[] = [];
  try {
    resource = tool.getResource?.(input);
  } catch {
    resource = undefined;
  }
  try {
    paths = tool.getPaths?.(input) ?? [];
  } catch {
    paths = [];
  }
  const permReq: PermissionRequest = {
    toolName: tool.name,
    input,
    summary,
    readOnly: tool.readOnly,
    resource,
    paths,
  };
  const decision = cfg.permissions.check(permReq);
  if (decision.behavior !== 'allow') {
    if (decision.behavior === 'ask') {
      yield { type: 'permission_request', id: tu.id, name: tool.name, summary, reason: decision.reason };
      let resp: ApprovalResponse;
      try {
        resp = await cfg.approver({ toolName: tool.name, input, summary, reason: decision.reason });
      } catch {
        resp = { approved: false, reason: '审批流程出错' };
      }
      if (!resp.approved) {
        const reason = resp.reason?.trim() ? `：${resp.reason.trim()}` : '';
        const f = fail(`用户拒绝了 ${tool.name} 调用${reason}`, true);
        yield f.event;
        return f.outcome;
      }
      if (resp.always) {
        cfg.permissions.addRules([cfg.permissions.buildSessionRule(permReq)]);
      }
    } else {
      const f = fail(`权限被拒绝：${decision.reason}`, true);
      yield f.event;
      return f.outcome;
    }
  }

  // 5. 执行
  const started = Date.now();
  const ctx: ToolContext = {
    cwd: cfg.cwd,
    sessionId: cfg.sessionId,
    signal: cfg.signal,
    settings: cfg.settings,
    fileState: cfg.fileState,
    todos: cfg.todos,
    spawnSubagent: cfg.spawnSubagent ?? undefined,
    background: cfg.background,
  };
  let result: ToolResult;
  try {
    const raw = await tool.execute(input, ctx);
    result =
      raw && typeof raw.content === 'string'
        ? raw
        : {
            content: String((raw as ToolResult | undefined)?.content ?? ''),
            isError: (raw as ToolResult | undefined)?.isError,
          };
  } catch (err) {
    if (isAbortError(err) || cfg.signal?.aborted) {
      const msg = 'Interrupted by user';
      yield {
        type: 'tool_end',
        id: tu.id,
        name: tool.name,
        result: { content: msg, isError: true },
        durationMs: Date.now() - started,
      };
      return { block: toolErrorBlock(tu.id, msg), aborted: true };
    }
    result = { content: `工具执行异常：${errorMessage(err)}`, isError: true };
  }
  const durationMs = Date.now() - started;

  // 6. PostToolUse hook
  const post = await cfg.hooks.run(
    'PostToolUse',
    {
      session_id: cfg.sessionId,
      tool_name: tool.name,
      tool_input: input,
      tool_response: { content: result.content.slice(0, 4000), is_error: Boolean(result.isError) },
    },
    cfg.signal,
  );
  for (const n of post.notices) yield { type: 'notice', level: 'warn', text: n };
  if (post.additionalContext.length > 0) {
    result = {
      ...result,
      content: `${result.content}\n\n<hook-context>\n${post.additionalContext.join('\n')}\n</hook-context>`,
    };
  }

  yield { type: 'tool_end', id: tu.id, name: tool.name, result, durationMs };
  if (tool.name === 'TodoWrite' && !result.isError) {
    yield { type: 'todos', todos: cfg.todos.get() };
  }

  const block: ContentBlock = {
    type: 'tool_result',
    tool_use_id: tu.id,
    content: result.content,
    is_error: result.isError || undefined,
  };
  if (cfg.signal?.aborted) return { block, aborted: true };
  return { block };
}

async function* fireStopHook(cfg: LoopConfig): AsyncGenerator<AgentEvent> {
  if (!cfg.hooks.has('Stop')) return;
  try {
    const res = await cfg.hooks.run('Stop', { session_id: cfg.sessionId }, cfg.signal);
    for (const n of res.notices) yield { type: 'notice', level: 'warn', text: n };
    for (const c of res.additionalContext) yield { type: 'notice', level: 'info', text: c };
  } catch {
    /* Stop hook 失败不影响结束 */
  }
}

export type { HooksConfig };
