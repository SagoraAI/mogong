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
      case 'initialize':
        return {
          protocolVersion: ACP_PROTOCOL_VERSION,
          agentCapabilities: {
            loadSession: false,
            promptCapabilities: { image: false, audio: false, embeddedContext: false },
          },
          authMethods: [],
          agentInfo: { name: 'mogong', version: VERSION },
        };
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
        throw Object.assign(new Error('session/load 未实现（loadSession=false）；请使用 session/new'), {
          rpcCode: -32601,
        });
      default:
        throw Object.assign(new Error(`Method not found: ${method}`), { rpcCode: -32601 });
    }
  }

  private async createSession(params: any): Promise<{ sessionId: string }> {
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
    const id = `sess_${crypto.randomBytes(6).toString('hex')}`;
    const permissionMode = this.opts.permissionMode ?? settings.permissions?.defaultMode ?? 'default';
    const runtime = new AgentRuntime({
      cwd,
      settings,
      resolved,
      mcpTools: manager.tools,
      permissionMode,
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
    this.sessions.set(id, session);
    return { sessionId: id };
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
