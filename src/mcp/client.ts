import { type ChildProcess, spawn } from 'node:child_process';
import type { McpServerConfig } from '../config/settings.js';
import { errorMessage } from '../core/errors.js';
import { VERSION } from '../core/version.js';
import { formatPromptResult, formatResourceResult, parsePromptsResult, parseResourcesResult } from './common.js';

export interface McpToolInfo {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  readOnlyHint?: boolean;
}

export interface McpCallResult {
  content: string;
  isError?: boolean;
}

export interface McpResourceInfo {
  uri: string;
  name?: string;
  description?: string;
  mimeType?: string;
}

export interface McpPromptArgument {
  name: string;
  description?: string;
  required?: boolean;
}

export interface McpPromptInfo {
  name: string;
  description?: string;
  arguments?: McpPromptArgument[];
}

/** MCP 连接的统一接口（stdio、legacy SSE 与 Streamable HTTP 传输都实现它） */
export interface McpConnection {
  readonly name: string;
  readonly connected: boolean;
  readonly error: string;
  connect(): Promise<void>;
  listTools(): Promise<McpToolInfo[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<McpCallResult>;
  /** 可选：server 未声明 resources / prompts 能力时可以不实现或抛 method not found */
  listResources?(): Promise<McpResourceInfo[]>;
  readResource?(uri: string): Promise<McpCallResult>;
  listPrompts?(): Promise<McpPromptInfo[]>;
  getPrompt?(name: string, args: Record<string, string>): Promise<string>;
  close(): Promise<void>;
}

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
  method: string;
}

const PROTOCOL_VERSION = '2025-06-18';

/** 最小 MCP 客户端：stdio 传输，行分隔 JSON-RPC 2.0 */
export class McpClient implements McpConnection {
  readonly name: string;
  private readonly config: McpServerConfig;
  private child: ChildProcess | null = null;
  private buffer = '';
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private connectedFlag = false;
  private closing = false;
  private lastError = '';
  private stderrTail = '';
  serverInfo?: { name?: string; version?: string };
  protocolVersion?: string;

  constructor(name: string, config: McpServerConfig) {
    this.name = name;
    this.config = config;
  }

  get connected(): boolean {
    return this.connectedFlag;
  }

  get error(): string {
    return this.lastError;
  }

  async connect(): Promise<void> {
    if (this.connectedFlag) return;
    const command = this.config.command;
    if (typeof command !== 'string' || command.trim() === '') {
      this.lastError = `MCP server "${this.name}" 缺少 command（stdio 传输需要 command；HTTP 传输请设置 type: "http" 与 url）`;
      throw new Error(this.lastError);
    }
    const child = spawn(command, this.config.args ?? [], {
      cwd: this.config.cwd ?? process.cwd(),
      env: { ...process.env, ...(this.config.env ?? {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => this.onData(chunk));
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-4000);
    });
    child.on('error', (err) => this.onExit(`启动失败：${err.message}`));
    child.on('exit', (code, signal) => this.onExit(`进程退出（code=${code ?? 'null'} signal=${signal ?? 'null'}）`));
    child.stdin?.on('error', () => {
      /* EPIPE 等：由 exit 处理 */
    });

    try {
      const init = await this.request(
        'initialize',
        {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'mogong', version: VERSION },
        },
        Math.min(this.config.timeoutMs ?? 15000, 15000),
      );
      this.protocolVersion = typeof init?.protocolVersion === 'string' ? init.protocolVersion : undefined;
      this.serverInfo = init?.serverInfo;
      this.notify('notifications/initialized', {});
      this.connectedFlag = true;
      if (!this.lastError) this.lastError = '';
    } catch (err) {
      this.lastError = this.lastError || errorMessage(err);
      await this.close().catch(() => {});
      throw new Error(this.lastError);
    }
  }

  async listTools(): Promise<McpToolInfo[]> {
    const out: McpToolInfo[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const res = await this.request('tools/list', cursor ? { cursor } : {});
      const tools: unknown[] = Array.isArray(res?.tools) ? res.tools : [];
      for (const raw of tools) {
        const t = raw as Record<string, any>;
        if (!t || typeof t.name !== 'string') continue;
        out.push({
          name: t.name,
          description: typeof t.description === 'string' ? t.description : undefined,
          inputSchema:
            t.inputSchema && typeof t.inputSchema === 'object' && !Array.isArray(t.inputSchema)
              ? (t.inputSchema as Record<string, unknown>)
              : { type: 'object', properties: {} },
          readOnlyHint: Boolean(t.annotations?.readOnlyHint),
        });
      }
      cursor = typeof res?.nextCursor === 'string' && res.nextCursor ? res.nextCursor : undefined;
      if (!cursor) break;
    }
    return out;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<McpCallResult> {
    const res = await this.request('tools/call', { name, arguments: args ?? {} });
    const parts: string[] = [];
    if (Array.isArray(res?.content)) {
      for (const raw of res.content) {
        const item = raw as Record<string, any>;
        if (!item || typeof item !== 'object') continue;
        if (item.type === 'text' && typeof item.text === 'string') parts.push(item.text);
        else if (item.type === 'image') parts.push(`[image: ${item.mimeType ?? 'unknown'}]`);
        else if (item.type === 'resource' && item.resource) {
          parts.push(
            typeof item.resource.text === 'string' ? item.resource.text : `[resource: ${item.resource.uri ?? ''}]`,
          );
        } else parts.push(JSON.stringify(item));
      }
    }
    if (parts.length === 0 && res?.structuredContent !== undefined) {
      parts.push(JSON.stringify(res.structuredContent));
    }
    return { content: parts.join('\n') || '(空结果)', isError: Boolean(res?.isError) };
  }

  async listResources(): Promise<McpResourceInfo[]> {
    const out: McpResourceInfo[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const res = await this.request('resources/list', cursor ? { cursor } : {});
      const parsed = parseResourcesResult(res);
      out.push(...parsed.resources);
      cursor = parsed.nextCursor;
      if (!cursor) break;
    }
    return out;
  }

  async readResource(uri: string): Promise<McpCallResult> {
    const res = await this.request('resources/read', { uri });
    return formatResourceResult(res);
  }

  async listPrompts(): Promise<McpPromptInfo[]> {
    const out: McpPromptInfo[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const res = await this.request('prompts/list', cursor ? { cursor } : {});
      const parsed = parsePromptsResult(res);
      out.push(...parsed.prompts);
      cursor = parsed.nextCursor;
      if (!cursor) break;
    }
    return out;
  }

  async getPrompt(name: string, args: Record<string, string>): Promise<string> {
    const res = await this.request('prompts/get', { name, arguments: args });
    return formatPromptResult(res);
  }

  async close(): Promise<void> {
    this.closing = true;
    this.connectedFlag = false;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error(`MCP server "${this.name}" 已关闭`));
    }
    this.pending.clear();
    const child = this.child;
    this.child = null;
    if (!child) return;
    try {
      child.stdin?.end();
    } catch {
      /* ignore */
    }
    try {
      child.kill('SIGTERM');
    } catch {
      /* ignore */
    }
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* ignore */
        }
        resolve();
      }, 1000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  // -------------------------------------------------------------------------

  private write(msg: unknown): void {
    const stdin = this.child?.stdin;
    if (!stdin || stdin.destroyed) return;
    try {
      stdin.write(`${JSON.stringify(msg)}\n`);
    } catch {
      /* 连接断开时由 pending 超时 / exit 处理 */
    }
  }

  private notify(method: string, params: unknown): void {
    this.write({ jsonrpc: '2.0', method, params });
  }

  private respond(id: unknown, result: unknown): void {
    this.write({ jsonrpc: '2.0', id, result });
  }

  private respondError(id: unknown, code: number, message: string): void {
    this.write({ jsonrpc: '2.0', id, error: { code, message } });
  }

  private request(method: string, params: unknown, timeoutMs?: number): Promise<any> {
    const child = this.child;
    if (!child || child.exitCode !== null) {
      return Promise.reject(new Error(this.lastError || `MCP server "${this.name}" 未连接`));
    }
    const id = this.nextId++;
    const timeout = timeoutMs ?? this.config.timeoutMs ?? 60000;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP 请求超时（${method}，${timeout}ms）`));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer, method });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    for (let idx = this.buffer.indexOf('\n'); idx !== -1; idx = this.buffer.indexOf('\n')) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      this.handleMessage(msg);
    }
  }

  private handleMessage(msg: any): void {
    if (!msg || typeof msg !== 'object') return;
    const hasId = msg.id !== undefined && msg.id !== null;
    // 服务端发来的请求
    if (typeof msg.method === 'string' && hasId) {
      if (msg.method === 'ping') this.respond(msg.id, {});
      else if (msg.method === 'roots/list') this.respond(msg.id, { roots: [] });
      else this.respondError(msg.id, -32601, `Method not found: ${msg.method}`);
      return;
    }
    // 对我们请求的响应
    if (hasId && ('result' in msg || 'error' in msg)) {
      const id = Number(msg.id);
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      clearTimeout(p.timer);
      if (msg.error) {
        const err = msg.error as { code?: number; message?: string };
        p.reject(new Error(`MCP 错误（${p.method}）：${err.message ?? JSON.stringify(err)}`));
      } else {
        p.resolve(msg.result);
      }
    }
    // 通知（无 id）忽略
  }

  private onExit(reason: string): void {
    if (!this.child && !this.connectedFlag) return;
    const wasClosing = this.closing;
    this.connectedFlag = false;
    this.child = null;
    if (!wasClosing) {
      const stderr = this.stderrTail.trim().slice(-500);
      this.lastError = `${reason}${stderr ? `；stderr: ${stderr}` : ''}`;
    }
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(
        new Error(
          wasClosing ? `MCP server "${this.name}" 已关闭` : `MCP server "${this.name}" 已断开：${this.lastError}`,
        ),
      );
    }
    this.pending.clear();
  }
}
