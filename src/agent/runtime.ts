import {
  DEFAULT_MAX_TURNS,
  type PermissionMode,
  type ProviderProfile,
  type ResolvedModelConfig,
  resolveModelConfig,
  type Settings,
} from '../config/settings.js';
import { compactedSummaryMessage, textOf, userMessage } from '../core/messages.js';
import type { Message, Provider, Usage } from '../core/types.js';
import { addUsage, emptyUsage } from '../core/types.js';
import { HookRunner } from '../hooks/runner.js';
import { type Approver, denyAllApprover, nextPermissionMode, PermissionEngine } from '../permissions/engine.js';
import { buildRules } from '../permissions/rules.js';
import { type CreateProviderDeps, createProvider } from '../providers/index.js';
import {
  findSessionFile,
  listSessionFiles,
  type SessionMeta,
  SessionStore,
  type SessionSummaryInfo,
} from '../session/store.js';
import { BackgroundTaskManager } from '../tasks/background.js';
import { FileStateTracker } from '../tools/file-state.js';
import {
  builtinTools,
  EXPLORE_TOOL_NAMES,
  type SubagentRequest,
  type Tool,
  ToolRegistry,
  type ToolResult,
} from '../tools/index.js';
import { TodoList } from '../tools/types.js';
import { compactConversation } from './compaction.js';
import {
  buildSubagentSystemPrompt,
  buildSystemPrompt,
  estimateConversationTokens,
  loadMemoryFiles,
  loadSkillsIndex,
} from './context.js';
import { type AgentEvent, type LoopConfig, runAgentLoop, type SubagentRunner } from './loop.js';

/** 用覆盖项按名字替换同名的内置工具；名字不冲突的覆盖项追加在后面 */
function mergeToolOverrides(base: Tool[], overrides?: Tool[]): Tool[] {
  if (!overrides || overrides.length === 0) return base;
  const byName = new Map(overrides.map((t) => [t.name, t]));
  const merged = base.map((t) => byName.get(t.name) ?? t);
  for (const t of overrides) {
    if (!base.some((b) => b.name === t.name)) merged.push(t);
  }
  return merged;
}

export interface RuntimeOptions {
  cwd: string;
  settings: Settings;
  resolved: ResolvedModelConfig;
  provider?: Provider;
  approver?: Approver;
  session?: SessionStore;
  mcpTools?: Tool[];
  /** 按名称覆盖内置工具（如 ACP 把 Bash 换成走客户端终端的版本） */
  toolOverrides?: Tool[];
  permissionMode?: PermissionMode;
  extraAllowRules?: string[];
  extraDenyRules?: string[];
  maxTurns?: number;
  autoCompact?: boolean;
  systemPromptExtra?: string;
  providerDeps?: CreateProviderDeps;
}

export interface ContextEstimate {
  tokens: number;
  window: number;
  ratio: number;
}

export interface CompactionReport {
  summary: string;
  dropped: number;
  kept: number;
}

/**
 * AgentRuntime：UI 唯一打交道的对象。
 * 持有会话历史、用量、provider/model、工具注册表、权限引擎与 hooks；
 * send() 产出统一的 AgentEvent 流，供 TUI 与 headless 模式消费。
 */
export class AgentRuntime {
  readonly cwd: string;
  readonly settings: Settings;
  providerName: string;
  profile: ProviderProfile & { type: string };
  provider: Provider;
  model: string;
  modelAlias?: string;
  contextWindow: number;
  maxTokens: number;
  temperature?: number;
  approver: Approver;
  readonly hooks: HookRunner;
  readonly permissions: PermissionEngine;
  readonly registry: ToolRegistry;
  readonly fileState = new FileStateTracker();
  readonly todos = new TodoList();
  readonly backgroundTasks = new BackgroundTaskManager();

  private readonly mcpTools: Tool[];
  /** 内置工具（已应用 toolOverrides） */
  private readonly baseTools: Tool[];
  private readonly providerDeps?: CreateProviderDeps;
  private readonly maxTurns: number;
  private readonly autoCompact: boolean;
  private readonly systemPromptExtra?: string;
  private sessionStore: SessionStore;
  private readonly historyMessages: Message[];
  private totalUsage: Usage;
  private systemPromptText: string;
  private abortController: AbortController | null = null;
  private sessionStartFired = false;

  constructor(opts: RuntimeOptions) {
    this.cwd = opts.cwd;
    this.settings = opts.settings;
    this.providerName = opts.resolved.providerName;
    this.profile = opts.resolved.profile;
    this.model = opts.resolved.model;
    this.modelAlias = opts.resolved.modelAlias;
    this.contextWindow = opts.resolved.contextWindow;
    this.maxTokens = opts.resolved.maxTokens;
    this.temperature = opts.resolved.temperature;
    this.providerDeps = opts.providerDeps;
    this.provider = opts.provider ?? createProvider(this.providerName, this.profile, this.providerDeps);
    this.mcpTools = opts.mcpTools ?? [];
    this.baseTools = mergeToolOverrides(builtinTools, opts.toolOverrides);
    this.registry = new ToolRegistry([...this.baseTools, ...this.mcpTools]);

    const settingsRules = buildRules({
      allow: opts.settings.permissions?.allow,
      deny: opts.settings.permissions?.deny,
      ask: opts.settings.permissions?.ask,
      source: 'settings',
    });
    const cliRules = buildRules({
      allow: opts.extraAllowRules,
      deny: opts.extraDenyRules,
      source: 'cli',
    });
    this.permissions = new PermissionEngine({
      cwd: this.cwd,
      rules: [...settingsRules, ...cliRules],
      mode: opts.permissionMode ?? opts.settings.permissions?.defaultMode ?? 'default',
    });
    this.hooks = new HookRunner(opts.settings.hooks ?? {}, this.cwd, {
      ...process.env,
      ...(opts.settings.env ?? {}),
    });
    this.approver = opts.approver ?? denyAllApprover;
    this.maxTurns = opts.maxTurns ?? opts.settings.maxTurns ?? DEFAULT_MAX_TURNS;
    this.autoCompact = opts.autoCompact ?? opts.settings.autoCompact ?? true;
    this.systemPromptExtra = opts.systemPromptExtra;

    this.sessionStore = opts.session ?? SessionStore.create(this.cwd, this.providerName, this.model);
    const state = this.sessionStore.loadState();
    this.historyMessages = state.messages;
    this.totalUsage = state.usage;
    this.systemPromptText = this.composeSystemPrompt();
  }

  // ---- 只读视图 ----

  get history(): Message[] {
    return this.historyMessages;
  }

  get usage(): Usage {
    return this.totalUsage;
  }

  get sessionId(): string {
    return this.sessionStore.sessionId;
  }

  get sessionFile(): string {
    return this.sessionStore.filePath;
  }

  get session(): SessionStore {
    return this.sessionStore;
  }

  get systemPrompt(): string {
    return this.systemPromptText;
  }

  get maxTurnsLimit(): number {
    return this.maxTurns;
  }

  private composeSystemPrompt(): string {
    return buildSystemPrompt({
      cwd: this.cwd,
      model: this.model,
      provider: this.providerName,
      memory: loadMemoryFiles(this.cwd),
      skills: loadSkillsIndex(this.cwd),
      extra: this.systemPromptExtra,
    });
  }

  // ---- 运行控制 ----

  abort(): void {
    this.abortController?.abort();
  }

  get running(): boolean {
    return this.abortController !== null;
  }

  /** Ctrl+B：把当前前台运行的 Bash 转入后台；没有可转的命令时返回 false */
  moveForegroundBashToBackground(): boolean {
    return this.backgroundTasks.detachForeground();
  }

  /** Shift+Tab：在 default → acceptEdits → plan 之间循环切换权限模式 */
  cyclePermissionMode(): PermissionMode {
    const next = nextPermissionMode(this.permissions.mode);
    this.permissions.setMode(next);
    return next;
  }

  contextEstimate(): ContextEstimate {
    const tokens = estimateConversationTokens(this.systemPromptText, this.historyMessages, this.registry.specs());
    return { tokens, window: this.contextWindow, ratio: this.contextWindow > 0 ? tokens / this.contextWindow : 0 };
  }

  private mainLoopConfig(signal: AbortSignal): LoopConfig {
    const spawnSubagent: SubagentRunner = (req) => this.runSubagent(req, 1, signal);
    return {
      provider: this.provider,
      model: this.model,
      system: this.systemPromptText,
      registry: this.registry,
      permissions: this.permissions,
      hooks: this.hooks,
      approver: this.approver,
      session: this.sessionStore,
      settings: this.settings,
      cwd: this.cwd,
      sessionId: this.sessionStore.sessionId,
      fileState: this.fileState,
      todos: this.todos,
      spawnSubagent,
      contextWindow: this.contextWindow,
      maxTokens: this.maxTokens,
      temperature: this.temperature,
      maxTurns: this.maxTurns,
      autoCompact: this.autoCompact,
      signal,
      background: this.backgroundTasks,
    };
  }

  /** 发送一条用户消息并产出 AgentEvent 流 */
  async *send(prompt: string): AsyncGenerator<AgentEvent> {
    const controller = new AbortController();
    this.abortController = controller;
    try {
      if (!this.sessionStartFired && this.hooks.has('SessionStart')) {
        this.sessionStartFired = true;
        const res = await this.hooks.run(
          'SessionStart',
          { session_id: this.sessionStore.sessionId, source: 'startup' },
          controller.signal,
        );
        for (const n of res.notices) yield { type: 'notice', level: 'warn', text: n };
      }

      let text = prompt;
      if (this.hooks.has('UserPromptSubmit')) {
        const res = await this.hooks.run(
          'UserPromptSubmit',
          { session_id: this.sessionStore.sessionId, prompt },
          controller.signal,
        );
        for (const n of res.notices) yield { type: 'notice', level: 'warn', text: n };
        if (res.blocked) {
          yield {
            type: 'notice',
            level: 'warn',
            text: `提示词被 UserPromptSubmit hook 阻断${res.reason ? `：${res.reason}` : ''}`,
          };
          yield { type: 'done', reason: 'completed', turns: 0 };
          return;
        }
        if (res.additionalContext.length > 0) {
          text = `${text}\n\n<hook-context>\n${res.additionalContext.join('\n')}\n</hook-context>`;
        }
      }

      const userMsg = userMessage(text);
      this.historyMessages.push(userMsg);
      this.sessionStore.appendMessage(userMsg);

      const cfg = this.mainLoopConfig(controller.signal);
      for await (const ev of runAgentLoop(this.historyMessages, cfg)) {
        if (ev.type === 'message') this.totalUsage = addUsage(this.totalUsage, ev.usage);
        else if (ev.type === 'compact' && ev.usage) this.totalUsage = addUsage(this.totalUsage, ev.usage);
        yield ev;
      }
    } finally {
      if (this.abortController === controller) this.abortController = null;
    }
  }

  /** 手动压缩（/compact）；对话太短返回 null */
  async compact(instructions?: string): Promise<CompactionReport | null> {
    if (this.historyMessages.length <= 2) return null;
    const res = await compactConversation({
      messages: this.historyMessages,
      provider: this.provider,
      model: this.model,
      contextWindow: this.contextWindow,
      instructions,
      maxTokens: Math.min(4096, this.maxTokens),
    });
    const summaryMsg = compactedSummaryMessage(res.summary);
    this.historyMessages.splice(0, this.historyMessages.length, summaryMsg, ...res.kept);
    this.sessionStore.appendCompact(res.summary, res.kept, res.dropped);
    if (res.usage.inputTokens > 0 || res.usage.outputTokens > 0) {
      this.totalUsage = addUsage(this.totalUsage, res.usage);
      this.sessionStore.appendUsage(res.usage);
    }
    return { summary: res.summary, dropped: res.dropped, kept: res.kept.length };
  }

  /** 清空对话并开启新会话（/clear） */
  reset(): void {
    this.historyMessages.length = 0;
    this.totalUsage = emptyUsage();
    this.todos.clear();
    this.sessionStore = SessionStore.create(this.cwd, this.providerName, this.model);
    this.sessionStartFired = false;
  }

  /** 热切换模型（/model） */
  switchModel(providerName?: string, model?: string): ResolvedModelConfig {
    let resolved: ResolvedModelConfig;
    if (model && !providerName) {
      resolved = resolveModelConfig(this.settings, { provider: this.providerName, model }, process.env);
    } else if (!model) {
      const env: NodeJS.ProcessEnv = { ...process.env };
      delete env.MOGONG_MODEL;
      const settings: Settings = { ...this.settings, model: undefined };
      resolved = resolveModelConfig(settings, providerName ? { provider: providerName } : {}, env);
    } else {
      resolved = resolveModelConfig(this.settings, { provider: providerName, model }, process.env);
    }
    this.providerName = resolved.providerName;
    this.profile = resolved.profile;
    this.model = resolved.model;
    this.modelAlias = resolved.modelAlias;
    this.contextWindow = resolved.contextWindow;
    this.maxTokens = resolved.maxTokens;
    this.temperature = resolved.temperature;
    this.provider = createProvider(this.providerName, this.profile, this.providerDeps);
    this.sessionStore.meta = { ...this.sessionStore.meta, provider: this.providerName, model: this.model };
    this.systemPromptText = this.composeSystemPrompt();
    return resolved;
  }

  listSessions(): SessionSummaryInfo[] {
    return listSessionFiles(this.cwd);
  }

  findSession(idOrPrefix: string): string | undefined {
    return findSessionFile(this.cwd, idOrPrefix);
  }

  /** 从会话文件恢复历史（/resume） */
  loadSession(filePath: string): { meta: SessionMeta; messageCount: number } {
    const store = SessionStore.open(filePath);
    const state = store.loadState();
    this.sessionStore = store;
    this.historyMessages.length = 0;
    this.historyMessages.push(...state.messages);
    this.totalUsage = state.usage;
    return { meta: store.meta, messageCount: this.historyMessages.length };
  }

  /**
   * 回退会话（/rewind）：把历史截断到倒数第 steps 条用户文本消息之前，
   * 并追加一条 rewind 日志条目（恢复会话时同样生效）。返回删除/保留的消息数。
   */
  rewind(steps = 1): { removed: number; kept: number } | null {
    if (!Number.isInteger(steps) || steps < 1) return null;
    const userIdx: number[] = [];
    this.historyMessages.forEach((m, i) => {
      if (m.role === 'user' && m.content.some((b) => b.type === 'text' && b.text.trim().length > 0)) userIdx.push(i);
    });
    if (userIdx.length === 0) return null;
    const target = userIdx[Math.max(0, userIdx.length - steps)]!;
    const kept = this.historyMessages.slice(0, target);
    const removed = this.historyMessages.length - kept.length;
    this.historyMessages.length = 0;
    this.historyMessages.push(...kept);
    this.sessionStore.appendRewind(kept);
    return { removed, kept: kept.length };
  }

  /** 子代理执行：独立上下文跑同一个循环（深度上限 2） */
  private async runSubagent(req: SubagentRequest, depth: number, signal?: AbortSignal): Promise<ToolResult> {
    if (depth > 2) {
      return { content: '无法继续派生子代理：已达到最大嵌套深度（2 层）。', isError: true };
    }
    const isExplore = req.subagentType === 'explore';
    const tools: Tool[] = isExplore
      ? this.baseTools.filter((t) => EXPLORE_TOOL_NAMES.includes(t.name))
      : [...this.baseTools.filter((t) => t.name !== 'Task'), ...this.mcpTools];
    const registry = new ToolRegistry(tools);
    const system = buildSubagentSystemPrompt({
      cwd: this.cwd,
      type: req.subagentType,
      model: this.model,
      provider: this.providerName,
    });
    const history: Message[] = [userMessage(req.prompt)];
    const spawnSubagent: SubagentRunner | null = depth < 2 ? (r) => this.runSubagent(r, depth + 1, signal) : null;
    const cfg: LoopConfig = {
      provider: this.provider,
      model: this.model,
      system,
      registry,
      permissions: this.permissions,
      hooks: this.hooks,
      approver: this.approver,
      session: null,
      settings: this.settings,
      cwd: this.cwd,
      sessionId: this.sessionStore.sessionId,
      fileState: this.fileState,
      todos: this.todos,
      spawnSubagent,
      contextWindow: this.contextWindow,
      maxTokens: this.maxTokens,
      temperature: this.temperature,
      maxTurns: 30,
      autoCompact: this.autoCompact,
      signal,
      background: this.backgroundTasks,
    };

    let finalText = '';
    let reason: string = 'completed';
    let turns = 0;
    for await (const ev of runAgentLoop(history, cfg)) {
      if (ev.type === 'message') {
        this.totalUsage = addUsage(this.totalUsage, ev.usage);
        this.sessionStore.appendUsage(ev.usage);
        const t = textOf(ev.message).trim();
        if (t) finalText = t;
      } else if (ev.type === 'done') {
        reason = ev.reason;
        turns = ev.turns;
      }
    }
    if (reason === 'aborted') return { content: '子代理被中断。', isError: true };
    const body = finalText || '(子代理没有给出文本报告)';
    return {
      content: `子代理（${req.subagentType}，${turns} 轮）报告：\n${body}`,
      isError: reason === 'error',
    };
  }
}
