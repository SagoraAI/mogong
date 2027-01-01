import crypto from 'node:crypto';
import process from 'node:process';
import { AgentRuntime } from '../agent/runtime.js';
import {
  loadSettingsWithInfo,
  type McpServerConfig,
  type PermissionMode,
  resolveModelConfig,
} from '../config/settings.js';
import { errorMessage } from '../core/errors.js';
import { textOf } from '../core/messages.js';
import { VERSION } from '../core/version.js';
import { McpManager } from '../mcp/manager.js';
import { applyPluginSettings } from '../plugins/registry.js';
import { listSessionFiles, SessionStore } from '../session/store.js';
import type { Tool } from '../tools/types.js';
import { type ClientFsBridge, createClientFsEditTool, createClientFsReadTool, createClientFsWriteTool } from './fs.js';
import { type ClientTerminalBridge, createClientTerminalBashTool } from './terminal.js';

const ACP_PROTOCOL_VERSION = 1;

export type AcpStopReason = 'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled';

interface AcpSession {
  id: string;
  cwd: string;
  runtime: AgentRuntime;
  manager: McpManager;
  lastToolCallId?: string;
  busy: boolean;
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: unknown;
  method?: string;
  params?: any;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

export interface AcpServerOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  provider?: string;
  model?: string;
  permissionMode?: PermissionMode;
  stdin?: NodeJS.ReadableStream;
  stdout?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
}

function toolKind(toolName: string): string {
  if (toolName === 'Bash') return 'execute';
  if (toolName === 'Write' || toolName === 'Edit') return 'edit';
  if (toolName === 'Read' || toolName === 'WebFetch') return 'read';
  if (toolName === 'Glob' || toolName === 'Grep' || toolName === 'WebSearch') return 'search';
  if (toolName === 'TodoWrite') return 'other';
  if (toolName.endsWith('__read_resource')) return 'read';
  return 'other';
}

function toMcpServerConfigs(list: unknown): Record<string, McpServerConfig> {
  const out: Record<string, McpServerConfig> = {};
  if (!Array.isArray(list)) return out;
  for (const raw of list) {
    const item = raw as Record<string, any>;
    if (!item || typeof item !== 'object' || typeof item.name !== 'string' || typeof item.command !== 'string')
      continue;
    out[item.name] = {
      type: 'stdio',
      command: item.command,
      args: Array.isArray(item.args) ? item.args.map(String) : [],
      env: item.env && typeof item.env === 'object' ? item.env : undefined,
    };
  }
  return out;
}

/**
 * ACP（Agent Client Protocol）服务端：通过 stdio 上的 NDJSON JSON-RPC 2.0 把 AgentRuntime
 * 暴露给编辑器 / IDE。支持 initialize、session/new、session/prompt、session/cancel、
 * session/update（消息 / 思考 / 工具调用 / 计划）与 session/request_permission。
 */
export class AcpServer {
  private readonly opts: AcpServerOptions;
  private readonly stdin: NodeJS.ReadableStream;
  private readonly stdout: NodeJS.WritableStream;
  private readonly stderr: NodeJS.WritableStream;
  private readonly env: NodeJS.ProcessEnv;
  private readonly sessions = new Map<string, AcpSession>();
  private readonly pendingOutgoing = new Map<
    number,
    { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();
  private nextOutgoingId = 1;
  private closed = false;
  /** initialize 时客户端声明的能力：terminal 为 true 时 Bash 走客户端终端 */
  private clientTerminal = false;
  /** initialize 时客户端声明的 fs 能力：对应的 Read / Write / Edit 走 fs/* 客户端方法 */
  private clientFs = { read: false, write: false };
  private readonly inflight = new Set<Promise<void>>();

  constructor(opts: AcpServerOptions = {}) {
    this.opts = opts;
    this.stdin = opts.stdin ?? process.stdin;
    this.stdout = opts.stdout ?? process.stdout;
    this.stderr = opts.stderr ?? process.stderr;
    this.env = opts.env ?? process.env;
  }

  private log(message: string): void {
    try {
      this.stderr.write(`[acp] ${message}\n`);
    } catch {
      /* ignore */
    }
  }

  private send(msg: Record<string, unknown>): void {
    if (this.closed) return;
    this.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
  }

  private notify(method: string, params: unknown): void {
    this.send({ method, params });
  }

  private respond(id: unknown, result: unknown): void {
    this.send({ id, result });
  }

  private respondError(id: unknown, code: number, message: string): void {
    this.send({ id, error: { code, message } });
  }

  private sessionUpdate(sessionId: string, update: Record<string, unknown>): void {
    this.notify('session/update', { sessionId, update });
  }

  /** 向客户端发起请求（如 session/request_permission），等待客户端响应 */
  private requestClient(method: string, params: unknown, timeoutMs = 10 * 60 * 1000): Promise<any> {
    const id = this.nextOutgoingId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingOutgoing.delete(id);
        reject(new Error(`客户端请求超时（${method}）`));
      }, timeoutMs);
      timer.unref?.();
      this.pendingOutgoing.set(id, { resolve, reject, timer });
      this.send({ id, method, params });
    });
  }

  /** 启动服务：从 stdin 读 NDJSON，直到流结束或收到关闭信号 */
  private track(p: Promise<void>): void {
    this.inflight.add(p);
    void p.finally(() => this.inflight.delete(p));
  }

  async run(): Promise<number> {
    return await new Promise<number>((resolve) => {
      let buffer = '';
      let finishing = false;
      this.stdin.setEncoding?.('utf8');
      this.stdin.on('data', (chunk: string | Buffer) => {
        buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        for (let idx = buffer.indexOf('\n'); idx !== -1; idx = buffer.indexOf('\n')) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (!line) continue;
          this.track(this.handleLine(line).catch(() => {}));
        }
      });
      const finish = (): void => {
        if (finishing) return;
        finishing = true;
        const rest = buffer.trim();
        buffer = '';
        if (rest) this.track(this.handleLine(rest).catch(() => {}));
        void (async () => {
          // 等已收到的请求都处理完（写出响应）再关闭
          while (this.inflight.size > 0) {
            await Promise.allSettled([...this.inflight]);
          }
          await this.close();
          resolve(0);
        })();
      };
      this.stdin.on('end', finish);
      this.stdin.on('close', finish);
      this.stdin.on('error', () => {
        if (finishing) return;
        finishing = true;
        void this.close().then(() => resolve(1));
      });
    });
  }

  async handleLine(line: string): Promise<void> {
    let msg: JsonRpcRequest;
    try {
      msg = JSON.parse(line) as JsonRpcRequest;
    } catch {
      this.respondError(null, -32700, 'Parse error');
      return;
    }
    if (!msg || typeof msg !== 'object') {
      this.respondError(null, -32600, 'Invalid Request');
      return;
    }
    const hasId = msg.id !== undefined && msg.id !== null;
    if (typeof msg.method !== 'string') {
      // 客户端对我们请求的响应
      if (hasId) {
        const id = Number(msg.id);
        const p = this.pendingOutgoing.get(id);
        if (p) {
          this.pendingOutgoing.delete(id);
          clearTimeout(p.timer);
          if (msg.error) p.reject(new Error(msg.error.message ?? 'client error'));
          else p.resolve(msg.result);
        }
      }
      return;
    }
    if (!hasId) {
      // 通知
      if (msg.method === 'session/cancel') this.cancelSession(msg.params?.sessionId);
      return;
    }
    try {
      const result = await this.handleRequest(msg.method, msg.params);
      this.respond(msg.id, result);
    } catch (err) {
      const code = (err as { rpcCode?: number }).rpcCode ?? -32603;
      this.respondError(msg.id, code, errorMessage(err));
    }
  }

  private async handleRequest(method: string, params: any): Promise<unknown> {
    switch (method) {
      case 'initialize': {
        const capabilities = params?.clientCapabilities;
        this.clientTerminal = capabilities?.terminal === true;
        this.clientFs = {
          read: capabilities?.fs?.readTextFile === true,
          write: capabilities?.fs?.writeTextFile === true,
        };
        return {
          protocolVersion: ACP_PROTOCOL_VERSION,
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { image: false, audio: false, embeddedContext: false },
          },
          authMethods: [],
          agentInfo: { name: 'mogong', version: VERSION },
        };
      }
      case 'authenticate':
        return {};
      case 'session/new':
        return await this.createSession(params);
      case 'session/prompt':
        return await this.prompt(params);
      case 'session/cancel':
        this.cancelSession(params?.sessionId);
        return null;
      case 'session/load':
        return await this.loadSession(params);
      default:
        throw Object.assign(new Error(`Method not found: ${method}`), { rpcCode: -32601 });
    }
  }

  private async createSession(params: any): Promise<{ sessionId: string }> {
    const id = `sess_${crypto.randomBytes(6).toString('hex')}`;
    const session = await this.openSession(params, id);
    this.sessions.set(id, session);
    return { sessionId: id };
  }

  /**
   * session/load：恢复已有会话并把历史回放给客户端（ACP 规范要求逐条发 session/update：
   * 用户消息 user_message_chunk、助手消息 agent_message_chunk）。
   * 会话 id 只按 <cwd> 的项目会话目录精确匹配，不接受任意文件路径。
   */
  private async loadSession(params: any): Promise<Record<string, never>> {
    const sessionId = params?.sessionId;
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      throw Object.assign(new Error('session/load 需要 sessionId'), { rpcCode: -32602 });
    }
    const cwd = typeof params?.cwd === 'string' && params.cwd.trim() ? params.cwd : (this.opts.cwd ?? process.cwd());
    let session = this.sessions.get(sessionId);
    if (!session) {
      const file = listSessionFiles(cwd).find((s) => s.sessionId === sessionId)?.filePath;
      if (!file) throw Object.assign(new Error(`未找到会话：${sessionId}`), { rpcCode: -32602 });
      session = await this.openSession(params, sessionId, SessionStore.open(file));
      this.sessions.set(sessionId, session);
    }
    this.replayHistory(session);
    return {};
  }

  private replayHistory(session: AcpSession): void {
    for (const message of session.runtime.history) {
      const kind =
        message.role === 'user' ? 'user_message_chunk' : message.role === 'assistant' ? 'agent_message_chunk' : null;
      if (!kind) continue;
      for (const block of message.content) {
        if (block.type !== 'text' || !block.text) continue;
        this.sessionUpdate(session.id, { sessionUpdate: kind, content: { type: 'text', text: block.text } });
      }
    }
  }

  /**
   * ACP 的 terminal/* 是一组客户端方法：把服务端要执行的命令交给编辑器终端。
   * 这里把它们包装成 ClientTerminalBridge 供客户端终端版 Bash 工具使用。
   */
  private terminalBridge(): ClientTerminalBridge {
    const request = (method: string, params: Record<string, unknown>) => this.requestClient(method, params);
    return {
      create: (params) =>
        request('terminal/create', {
          sessionId: params.sessionId,
          command: params.command,
          args: params.args ?? [],
          cwd: params.cwd,
          env: Object.entries(params.env ?? {}).map(([name, value]) => ({ name, value })),
          outputByteLimit: params.outputByteLimit,
        }),
      waitForExit: (sessionId, terminalId) => request('terminal/wait_for_exit', { sessionId, terminalId }),
      output: (sessionId, terminalId) => request('terminal/output', { sessionId, terminalId }),
      kill: async (sessionId, terminalId) => {
        await request('terminal/kill', { sessionId, terminalId });
      },
      release: async (sessionId, terminalId) => {
        await request('terminal/release', { sessionId, terminalId });
      },
    };
  }

  /**
   * ACP 的 fs/* 是一组客户端方法：文件读写交给客户端（编辑器的文件系统）。
   * 这里把它们包装成 ClientFsBridge 供客户端文件系统版的 Read / Write 工具使用。
   */
  private fsBridge(): ClientFsBridge {
    return {
      readTextFile: async (params) => {
        const res = await this.requestClient('fs/read_text_file', params);
        return { content: typeof res?.content === 'string' ? res.content : '' };
      },
      writeTextFile: async (params) => {
        await this.requestClient('fs/write_text_file', params);
      },
    };
  }

  /**
   * 本会话的工具覆盖项：按 initialize 里客户端声明的能力，
   * 把 Bash（terminal）与 Read / Write / Edit（fs）换成走客户端协议的版本。
   */
  private clientToolOverrides(sessionId: string): Tool[] | undefined {
    const overrides: Tool[] = [];
    if (this.clientTerminal) {
      overrides.push(createClientTerminalBashTool(this.terminalBridge(), sessionId));
    }
    if (this.clientFs.read || this.clientFs.write) {
      const bridge = this.fsBridge();
      if (this.clientFs.read) overrides.push(createClientFsReadTool(bridge, sessionId));
      if (this.clientFs.write) overrides.push(createClientFsWriteTool(bridge, sessionId));
      // Edit 需要先读后写（整文件读 → 替换 → 写回），两种能力都声明时才接管
      if (this.clientFs.read && this.clientFs.write) overrides.push(createClientFsEditTool(bridge, sessionId));
    }
    return overrides.length > 0 ? overrides : undefined;
  }

  /**
   * 建会话（runtime + MCP + 授权回调）。`id` 同时作为磁盘会话 id，
   * 这样 session/load 能按 id 找回来；`existing` 传入已打开的存储用于恢复会话。
   */
  private async openSession(params: any, id: string, existing?: SessionStore): Promise<AcpSession> {
    const cwd = typeof params?.cwd === 'string' && params.cwd.trim() ? params.cwd : (this.opts.cwd ?? process.cwd());
    const loaded = loadSettingsWithInfo(cwd, this.env);
    let settings = applyPluginSettings(loaded.settings, cwd);
    const acpServers = toMcpServerConfigs(params?.mcpServers);
    if (Object.keys(acpServers).length > 0) {
      settings = { ...settings, mcpServers: { ...(settings.mcpServers ?? {}), ...acpServers } };
    }
    const resolved = resolveModelConfig(settings, { provider: this.opts.provider, model: this.opts.model }, this.env);
    const { manager, warnings } = await McpManager.start(settings.mcpServers ?? {}, cwd);
    for (const w of warnings) this.log(w);
    const permissionMode = this.opts.permissionMode ?? settings.permissions?.defaultMode ?? 'default';
    const store = existing ?? SessionStore.create(cwd, resolved.providerName, resolved.model, id);
    const toolOverrides = this.clientToolOverrides(id);
    const runtime = new AgentRuntime({
      cwd,
      settings,
      resolved,
      mcpTools: manager.tools,
      toolOverrides,
      permissionMode,
      session: store,
    });
    const session: AcpSession = { id, cwd, runtime, manager, busy: false };
    runtime.approver = async (req) => {
      const toolCallId = session.lastToolCallId ?? `call_${crypto.randomBytes(4).toString('hex')}`;
      try {
        const res = await this.requestClient('session/request_permission', {
          sessionId: id,
          toolCall: {
            toolCallId,
            title: `${req.toolName}: ${req.summary}`.slice(0, 200),
            kind: toolKind(req.toolName),
            status: 'pending',
            rawInput: req.input,
          },
          options: [
            { optionId: 'allow_once', name: '允许一次', kind: 'allow_once' },
            { optionId: 'allow_always', name: '本次会话总是允许', kind: 'allow_always' },
            { optionId: 'reject_once', name: '拒绝', kind: 'reject_once' },
          ],
        });
        const outcome = (res as any)?.outcome;
        if (outcome?.outcome === 'selected') {
          if (outcome.optionId === 'allow_once') return { approved: true };
          if (outcome.optionId === 'allow_always') return { approved: true, always: true };
          return { approved: false, reason: '用户在客户端拒绝了该操作' };
        }
        return { approved: false, reason: '用户取消了授权' };
      } catch (err) {
        return { approved: false, reason: errorMessage(err) };
      }
    };
    return session;
  }

  private cancelSession(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session) session.runtime.abort();
  }

  private async prompt(params: any): Promise<{ stopReason: AcpStopReason }> {
    const sessionId = params?.sessionId;
    const session = typeof sessionId === 'string' ? this.sessions.get(sessionId) : undefined;
    if (!session) {
      throw Object.assign(new Error(`未知会话：${String(sessionId)}`), { rpcCode: -32602 });
    }
    if (session.busy) {
      throw Object.assign(new Error('该会话正在处理另一个 prompt'), { rpcCode: -32000 });
    }
    const parts: string[] = [];
    if (Array.isArray(params?.prompt)) {
      for (const raw of params.prompt) {
        const block = raw as Record<string, any>;
        if (!block || typeof block !== 'object') continue;
        if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
        else if (block.type === 'resource_link' && typeof block.uri === 'string') {
          parts.push(`[resource_link: ${block.name ?? block.uri} ${block.uri}]`);
        } else if (block.type === 'resource' && block.resource?.text) {
          parts.push(String(block.resource.text));
        }
      }
    }
    const text = parts.join('\n').trim();
    if (!text) throw Object.assign(new Error('prompt 中没有可用的文本内容'), { rpcCode: -32602 });

    session.busy = true;
    let stopReason: AcpStopReason = 'end_turn';
    let sawTextDelta = false;
    try {
      for await (const ev of session.runtime.send(text)) {
        switch (ev.type) {
          case 'text_delta':
            if (ev.text) {
              sawTextDelta = true;
              this.sessionUpdate(session.id, {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: ev.text },
              });
            }
            break;
          case 'thinking_delta':
            if (ev.text) {
              this.sessionUpdate(session.id, {
                sessionUpdate: 'agent_thought_chunk',
                content: { type: 'text', text: ev.text },
              });
            }
            break;
          case 'message': {
            const fullText = textOf(ev.message);
            if (!sawTextDelta && fullText) {
              this.sessionUpdate(session.id, {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: fullText },
              });
            }
            sawTextDelta = false;
            if (ev.stopReason === 'refusal') stopReason = 'refusal';
            else if (ev.stopReason === 'max_tokens') stopReason = 'max_tokens';
            break;
          }
          case 'tool_start':
            session.lastToolCallId = ev.id;
            this.sessionUpdate(session.id, {
              sessionUpdate: 'tool_call',
              toolCallId: ev.id,
              title: `${ev.name}: ${ev.summary}`.slice(0, 200),
              kind: toolKind(ev.name),
              status: 'in_progress',
              rawInput: ev.input,
            });
            break;
          case 'tool_end':
            this.sessionUpdate(session.id, {
              sessionUpdate: 'tool_call_update',
              toolCallId: ev.id,
              status: ev.denied || ev.result.isError ? 'failed' : 'completed',
              content: [{ type: 'content', content: { type: 'text', text: ev.result.content.slice(0, 8000) } }],
              rawOutput: { isError: Boolean(ev.result.isError), denied: Boolean(ev.denied), durationMs: ev.durationMs },
            });
            break;
          case 'todos':
            this.sessionUpdate(session.id, {
              sessionUpdate: 'plan',
              entries: ev.todos.map((t) => ({
                content: t.content,
                priority: 'medium',
                status: t.status,
              })),
            });
            break;
          case 'notice':
            this.sessionUpdate(session.id, {
              sessionUpdate: 'agent_thought_chunk',
              content: { type: 'text', text: `[${ev.level}] ${ev.text}` },
            });
            break;
          case 'compact':
            this.sessionUpdate(session.id, {
              sessionUpdate: 'agent_thought_chunk',
              content: { type: 'text', text: `[compact] 已压缩 ${ev.dropped} 条历史消息` },
            });
            break;
          case 'done':
            if (ev.reason === 'aborted') stopReason = 'cancelled';
            else if (ev.reason === 'max_turns') stopReason = 'max_turn_requests';
            break;
          case 'permission_request':
          case 'turn_start':
            break;
        }
      }
    } finally {
      session.busy = false;
    }
    return { stopReason };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pendingOutgoing.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('ACP 服务已关闭'));
    }
    this.pendingOutgoing.clear();
    for (const s of this.sessions.values()) {
      s.runtime.abort();
      await s.manager.close().catch(() => {});
    }
    this.sessions.clear();
  }
}

/** `mogong acp` 子命令入口：stdio JSON-RPC 服务直到 stdin 关闭 */
export async function runAcpServer(opts: Omit<AcpServerOptions, 'stdin' | 'stdout' | 'stderr'> = {}): Promise<number> {
  const server = new AcpServer(opts);
  return await server.run();
}
