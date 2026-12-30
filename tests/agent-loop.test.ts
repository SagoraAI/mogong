import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentEvent } from '../src/agent/loop.js';
import { AgentRuntime } from '../src/agent/runtime.js';
import type { MockTurnConfig, ResolvedModelConfig, Settings } from '../src/config/settings.js';
import { textOf } from '../src/core/messages.js';
import type { Provider } from '../src/core/types.js';
import type { Approver } from '../src/permissions/engine.js';
import { MockProvider } from '../src/providers/mock.js';
import { readSessionFile } from '../src/session/store.js';

let cwd: string;
let home: string;
let savedHome: string | undefined;

beforeEach(() => {
  savedHome = process.env.MOGONG_HOME;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mogong-loop-'));
  cwd = path.join(root, 'repo');
  home = path.join(root, 'home');
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  process.env.MOGONG_HOME = home;
});

afterEach(() => {
  if (savedHome === undefined) delete process.env.MOGONG_HOME;
  else process.env.MOGONG_HOME = savedHome;
  fs.rmSync(cwd, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

interface HarnessOptions {
  turns?: MockTurnConfig[];
  settings?: Settings;
  contextWindow?: number;
  approver?: Approver;
  provider?: Provider;
  autoCompact?: boolean;
  maxTurns?: number;
  permissionMode?: 'default' | 'acceptEdits' | 'plan' | 'bypassPermissions';
  extraAllowRules?: string[];
}

function makeHarness(opts: HarnessOptions = {}) {
  const settings: Settings = { ...(opts.settings ?? {}) };
  const resolved: ResolvedModelConfig = {
    providerName: 'mock',
    profile: { type: 'mock', model: 'mock' },
    model: 'mock',
    contextWindow: opts.contextWindow ?? 128000,
    maxTokens: 4096,
  };
  let approverCalls = 0;
  const baseApprover: Approver = opts.approver ?? (async () => ({ approved: true }));
  const approver: Approver = async (req) => {
    approverCalls++;
    return baseApprover(req);
  };
  const provider = opts.provider ?? new MockProvider({ turns: opts.turns ?? [{ text: 'ok' }] });
  const runtime = new AgentRuntime({
    cwd,
    settings,
    resolved,
    provider,
    approver,
    autoCompact: opts.autoCompact ?? true,
    maxTurns: opts.maxTurns,
    permissionMode: opts.permissionMode,
    extraAllowRules: opts.extraAllowRules,
  });
  return { runtime, provider, getApproverCalls: () => approverCalls };
}

async function run(runtime: AgentRuntime, prompt: string, onEvent?: (ev: AgentEvent) => void): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const ev of runtime.send(prompt)) {
    events.push(ev);
    onEvent?.(ev);
  }
  return events;
}

type DoneEvent = Extract<AgentEvent, { type: 'done' }>;
type ToolEndEvent = Extract<AgentEvent, { type: 'tool_end' }>;
type MessageEvent = Extract<AgentEvent, { type: 'message' }>;

function lastDone(events: AgentEvent[]): DoneEvent {
  const done = events.filter((e): e is DoneEvent => e.type === 'done').pop();
  if (!done) throw new Error('no done event');
  return done;
}
function toolEnds(events: AgentEvent[]): ToolEndEvent[] {
  return events.filter((e): e is ToolEndEvent => e.type === 'tool_end');
}
function messagesOf(events: AgentEvent[]): MessageEvent[] {
  return events.filter((e): e is MessageEvent => e.type === 'message');
}

describe('Agent 循环（MockProvider 端到端）', () => {
  it.skipIf(process.platform === 'win32')('完整循环：Write → Bash → 最终文本，会话 JSONL 与用量落盘', async () => {
    const { runtime } = makeHarness({
      turns: [
        { toolUse: [{ name: 'Write', input: { file_path: 'hello.txt', content: 'hello world\n' } }] },
        { toolUse: [{ name: 'Bash', input: { command: 'cat hello.txt' } }] },
        { text: '已完成。' },
      ],
    });
    const events = await run(runtime, '写个文件并验证');

    expect(fs.readFileSync(path.join(cwd, 'hello.txt'), 'utf8')).toBe('hello world\n');

    const ends = toolEnds(events);
    expect(ends.map((e) => e.name)).toEqual(['Write', 'Bash']);
    expect(ends[0]!.result.isError).toBeFalsy();
    expect(ends[1]!.result.isError).toBeFalsy();
    expect(ends[1]!.result.content).toContain('hello world');

    const msgs = messagesOf(events);
    expect(msgs.map((m) => m.stopReason)).toEqual(['tool_use', 'tool_use', 'end_turn']);
    const streamed = events
      .filter((e): e is Extract<AgentEvent, { type: 'text_delta' }> => e.type === 'text_delta')
      .map((e) => e.text)
      .join('');
    expect(streamed).toBe('已完成。');
    expect(events.filter((e) => e.type === 'turn_start')).toHaveLength(3);
    expect(lastDone(events)).toMatchObject({ type: 'done', reason: 'completed', turns: 3 });

    // 会话日志
    const state = readSessionFile(runtime.sessionFile);
    expect(state.messages).toHaveLength(6);
    expect(state.messages[0]!.role).toBe('user');
    expect(textOf(state.messages[0]!)).toBe('写个文件并验证');
    const lastMsg = state.messages[5]!;
    expect(textOf(lastMsg)).toBe('已完成。');
    expect(state.usage.inputTokens).toBeGreaterThan(0);
    expect(runtime.usage).toEqual(state.usage);

    // 工具结果消息里包含 is_error 信息（Bash 成功不带 error）
    const toolResultMsg = state.messages[4]!;
    expect(toolResultMsg.content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'call_mock_2_0' });
  });

  it('审批被拒绝：不执行工具并回传原因', async () => {
    const { runtime, getApproverCalls } = makeHarness({
      turns: [{ toolUse: [{ name: 'Write', input: { file_path: 'x.txt', content: 'no' } }] }, { text: '好的，不写了' }],
      approver: async () => ({ approved: false, reason: '不需要写文件' }),
    });
    const events = await run(runtime, '写文件');
    expect(fs.existsSync(path.join(cwd, 'x.txt'))).toBe(false);
    expect(getApproverCalls()).toBe(1);
    const end = toolEnds(events)[0]!;
    expect(end.denied).toBe(true);
    expect(end.result.isError).toBe(true);
    expect(end.result.content).toContain('不需要写文件');
    expect(events.some((e) => e.type === 'permission_request')).toBe(true);
    const state = readSessionFile(runtime.sessionFile);
    const toolResult = state.messages[2]!.content[0] as { content: string; is_error?: boolean };
    expect(toolResult.is_error).toBe(true);
    expect(toolResult.content).toContain('用户拒绝');
    expect(lastDone(events)).toMatchObject({ reason: 'completed', turns: 2 });
  });

  it('审批“总是允许”写入会话规则，后续同类调用不再询问', async () => {
    const { runtime, getApproverCalls } = makeHarness({
      turns: [
        { toolUse: [{ name: 'Write', input: { file_path: 'a.txt', content: 'v1' } }] },
        { toolUse: [{ name: 'Write', input: { file_path: 'a.txt', content: 'v2' } }] },
        { text: '完成' },
      ],
      approver: async () => ({ approved: true, always: true }),
    });
    await run(runtime, '写两次');
    expect(getApproverCalls()).toBe(1);
    expect(fs.readFileSync(path.join(cwd, 'a.txt'), 'utf8')).toBe('v2');
  });

  it.skipIf(process.platform === 'win32')('PreToolUse hook 阻断工具执行', async () => {
    const { runtime } = makeHarness({
      turns: [{ toolUse: [{ name: 'Bash', input: { command: 'touch forbidden.txt' } }] }, { text: 'hook 已阻止' }],
      settings: {
        hooks: {
          PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo "禁止执行该命令" >&2; exit 2' }] }],
        },
      },
    });
    const events = await run(runtime, '执行命令');
    expect(fs.existsSync(path.join(cwd, 'forbidden.txt'))).toBe(false);
    const end = toolEnds(events)[0]!;
    expect(end.result.isError).toBe(true);
    expect(end.result.content).toContain('禁止执行');
    expect(end.result.content).toContain('PreToolUse hook');
    expect(lastDone(events)).toMatchObject({ reason: 'completed', turns: 2 });
  });

  it.skipIf(process.platform === 'win32')('中途 abort：终止工具并为历史补上中断结果', async () => {
    const { runtime } = makeHarness({
      turns: [{ toolUse: [{ name: 'Bash', input: { command: 'sleep 5' } }] }],
    });
    const t0 = Date.now();
    let aborted = false;
    const events = await run(runtime, '跑个长命令', (ev) => {
      if (ev.type === 'tool_start' && !aborted) {
        aborted = true;
        setTimeout(() => runtime.abort(), 120);
      }
    });
    expect(Date.now() - t0).toBeLessThan(4000);
    expect(lastDone(events).reason).toBe('aborted');
    const lastMsg = runtime.history[runtime.history.length - 1]!;
    const block = lastMsg.content[0] as { type: string; is_error?: boolean };
    expect(block.type).toBe('tool_result');
    expect(block.is_error).toBe(true);
    // 中断后的历史仍然合法：每个 tool_use 都有配对 tool_result
    const state = readSessionFile(runtime.sessionFile);
    expect(state.messages[state.messages.length - 1]!.role).toBe('user');
    expect(runtime.running).toBe(false);
  });

  it('max_tokens 截断的 tool_use 不执行，回错误让模型重试', async () => {
    const { runtime } = makeHarness({
      turns: [
        { toolUse: [{ name: 'Write', input: { file_path: 't.txt', content: 'x' } }], stopReason: 'max_tokens' },
        { text: '重试完成' },
      ],
    });
    const events = await run(runtime, '写文件');
    expect(fs.existsSync(path.join(cwd, 't.txt'))).toBe(false);
    const end = toolEnds(events)[0]!;
    expect(end.result.isError).toBe(true);
    expect(end.result.content).toContain('max_tokens');
    expect(lastDone(events)).toMatchObject({ reason: 'completed', turns: 2 });
  });

  it('非法 JSON 参数（rawArguments）不执行工具', async () => {
    let calls = 0;
    const provider: Provider = {
      id: 'raw',
      defaultModel: 'm',
      async *stream() {
        calls++;
        if (calls === 1) {
          yield {
            type: 'done',
            message: {
              role: 'assistant',
              content: [{ type: 'tool_use', id: 't1', name: 'Read', input: {}, rawArguments: '{bad json' }],
            },
            stopReason: 'tool_use',
            usage: { inputTokens: 5, outputTokens: 5 },
          } as const;
        } else {
          yield {
            type: 'done',
            message: { role: 'assistant', content: [{ type: 'text', text: '已修正' }] },
            stopReason: 'end_turn',
            usage: { inputTokens: 5, outputTokens: 5 },
          } as const;
        }
      },
    };
    const { runtime } = makeHarness({ provider });
    const events = await run(runtime, '读文件');
    const end = toolEnds(events)[0]!;
    expect(end.name).toBe('Read');
    expect(end.result.isError).toBe(true);
    expect(end.result.content).toContain('InputValidationError');
    expect(end.result.content).toContain('{bad json');
    expect(lastDone(events).reason).toBe('completed');
  });

  it('未知工具与参数校验失败都回错误结果', async () => {
    const { runtime } = makeHarness({
      turns: [
        {
          toolUse: [
            { name: 'NoSuchTool', input: {} },
            { name: 'Read', input: {} },
          ],
        },
        { text: '好' },
      ],
    });
    const events = await run(runtime, '调用工具');
    const ends = toolEnds(events);
    expect(ends).toHaveLength(2);
    expect(ends[0]!.result.isError).toBe(true);
    expect(ends[0]!.result.content).toContain('未知工具');
    expect(ends[1]!.result.isError).toBe(true);
    expect(ends[1]!.result.content).toContain('InputValidationError');
    expect(lastDone(events).reason).toBe('completed');
  });

  it('TodoWrite 更新待办并发出 todos 事件', async () => {
    const { runtime } = makeHarness({
      turns: [
        {
          toolUse: [
            {
              name: 'TodoWrite',
              input: {
                todos: [
                  { content: '分析代码', status: 'completed' },
                  { content: '修复 bug', status: 'in_progress' },
                ],
              },
            },
          ],
        },
        { text: 'done' },
      ],
    });
    const events = await run(runtime, '规划任务');
    const todoEv = events.find((e) => e.type === 'todos');
    expect(todoEv).toBeTruthy();
    if (todoEv && todoEv.type === 'todos') {
      expect(todoEv.todos).toHaveLength(2);
      expect(todoEv.todos[1]!.status).toBe('in_progress');
    }
    expect(runtime.todos.get()).toHaveLength(2);
    // TodoWrite 是只读工具，不触发审批
    expect(toolEnds(events)[0]!.result.isError).toBeFalsy();
  });

  it('自动压缩：超阈值触发摘要并落盘 compact 条目', async () => {
    const longText = '很长的回答'.repeat(300); // ≈1500 token
    const { runtime } = makeHarness({
      contextWindow: 2000,
      turns: [
        { toolUse: [{ name: 'TodoWrite', input: { todos: [{ content: '阶段一', status: 'completed' }] } }] },
        {
          text: longText,
          toolUse: [{ name: 'TodoWrite', input: { todos: [{ content: '阶段二', status: 'in_progress' }] } }],
        },
        { text: 'SUMMARY-OK' },
        { text: '最终回答' },
      ],
    });
    const events = await run(runtime, '长问题');
    const compactEv = events.find((e) => e.type === 'compact');
    expect(compactEv).toBeTruthy();
    if (compactEv && compactEv.type === 'compact') {
      expect(compactEv.summary).toBe('SUMMARY-OK');
      expect(compactEv.dropped).toBe(5);
    }
    expect(lastDone(events)).toMatchObject({ reason: 'completed', turns: 3 });
    expect(runtime.history).toHaveLength(2);
    expect(textOf(runtime.history[0]!)).toContain('SUMMARY-OK');
    expect(textOf(runtime.history[1]!)).toBe('最终回答');

    const state = readSessionFile(runtime.sessionFile);
    expect(state.messages).toHaveLength(2);
    expect(textOf(state.messages[0]!)).toContain('<summary>');
    expect(textOf(state.messages[1]!)).toBe('最终回答');
    // 摘要请求的用量也计入累计与会话
    expect(runtime.usage.inputTokens).toBe(400);
    expect(state.usage).toEqual(runtime.usage);
  });

  it('Task 子代理：独立上下文执行并把报告交回主循环', async () => {
    fs.writeFileSync(path.join(cwd, 'abc.txt'), 'xyz\n');
    const { runtime } = makeHarness({
      turns: [
        {
          toolUse: [
            {
              name: 'Task',
              input: { description: '读取 abc', prompt: '读取 abc.txt 并报告内容', subagent_type: 'explore' },
            },
          ],
        },
        { toolUse: [{ name: 'Read', input: { file_path: 'abc.txt' } }] },
        { text: '子代理报告：abc 的内容为 xyz' },
        { text: '主代理完成' },
      ],
    });
    const events = await run(runtime, '查一下 abc.txt');
    const ends = toolEnds(events);
    expect(ends).toHaveLength(1);
    expect(ends[0]!.name).toBe('Task');
    expect(ends[0]!.result.isError).toBeFalsy();
    expect(ends[0]!.result.content).toContain('子代理报告');
    expect(ends[0]!.result.content).toContain('2 轮');
    expect(lastDone(events)).toMatchObject({ reason: 'completed', turns: 2 });
    expect(messagesOf(events)).toHaveLength(2);

    // 主会话只落主循环消息；子代理用量以 usage 条目记录
    const state = readSessionFile(runtime.sessionFile);
    expect(state.messages).toHaveLength(4);
    expect(state.usage.inputTokens).toBe(400); // 主 2 轮 + 子代理 2 轮，每轮 mock 计 100
  });

  it.skipIf(process.platform === 'win32')('UserPromptSubmit hook 可阻断提示词', async () => {
    const { runtime } = makeHarness({
      turns: [{ text: '不会执行' }],
      settings: {
        hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'echo "提示词不合规" >&2; exit 2' }] }] },
      },
    });
    const events = await run(runtime, '你好');
    const notice = events.find((e) => e.type === 'notice');
    expect(notice && notice.type === 'notice' ? notice.text : '').toContain('阻断');
    expect(lastDone(events)).toMatchObject({ reason: 'completed', turns: 0 });
    expect(runtime.history).toHaveLength(0);
  });

  it('plan 模式拒绝写操作；reset 开启新会话', async () => {
    const { runtime } = makeHarness({
      permissionMode: 'plan',
      turns: [
        { toolUse: [{ name: 'Write', input: { file_path: 'p.txt', content: 'x' } }] },
        { text: '我只能提供方案' },
      ],
    });
    const events = await run(runtime, '写文件');
    expect(fs.existsSync(path.join(cwd, 'p.txt'))).toBe(false);
    const end = toolEnds(events)[0]!;
    expect(end.denied).toBe(true);
    expect(end.result.content).toContain('plan');

    const oldSession = runtime.sessionId;
    runtime.reset();
    expect(runtime.sessionId).not.toBe(oldSession);
    expect(runtime.history).toHaveLength(0);
    expect(runtime.usage.inputTokens).toBe(0);
  });

  it.skipIf(process.platform === 'win32')(
    'SessionStart hook 仅在首次发送时执行，Stop hook 在每次完成时执行',
    async () => {
      const startLog = path.join(cwd, 'start.log');
      const stopLog = path.join(cwd, 'stop.log');
      const { runtime } = makeHarness({
        turns: [{ text: '第一次' }, { text: '第二次' }],
        settings: {
          hooks: {
            SessionStart: [{ hooks: [{ type: 'command', command: `echo started >> "${startLog}"` }] }],
            Stop: [{ hooks: [{ type: 'command', command: `echo stopped >> "${stopLog}"` }] }],
          },
        },
      });
      await run(runtime, '你好');
      await run(runtime, '再来');
      expect(fs.readFileSync(startLog, 'utf8').trim().split('\n')).toHaveLength(1);
      expect(fs.readFileSync(stopLog, 'utf8').trim().split('\n')).toHaveLength(2);
    },
  );
});
