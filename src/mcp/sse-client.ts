import { errorMessage } from '../core/errors.js';
import { VERSION } from '../core/version.js';
import { parseSSE } from '../providers/sse.js';
import type { McpCallResult, McpConnection, McpPromptInfo, McpResourceInfo, McpToolInfo } from './client.js';
import {
  formatPromptResult,
  formatResourceResult,
  parseCallToolResult,
  parsePromptsResult,
  parseResourcesResult,
} from './common.js';
import { McpOAuth, type McpOAuthConfig, type OAuthDeps } from './oauth.js';

export interface McpSseClientConfig {
  url: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  oauth?: boolean | McpOAuthConfig;
}

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
  method: string;
}

/**
 * MCP legacy HTTP+SSE 客户端（server 配置 `type: "sse"` + `url`，对应 2024-11-05 规范）：
 * GET url 建立 SSE 长连接，等待 `event: endpoint` 给出消息 POST 地址；
 * 请求通过 POST 发到该地址，响应从 SSE 流的 `message` 事件中返回。
 */
export class McpSseClient implements McpConnection {
  readonly name: string;
  private readonly url: string;
  private readonly headers: Record<string, string>;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly oauth?: McpOAuth;
  private endpointUrl?: string;
  private abort?: AbortController;
  private pending = new Map<number, PendingRequest>();
  private endpointWaiters: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];
  private nextId = 1;
  private connectedFlag = false;
  private lastError = '';

  constructor(name: string, config: McpSseClientConfig, fetchFn?: typeof fetch, oauthDeps?: OAuthDeps) {
    this.name = name;
    this.url = config.url;
    this.headers = config.headers ?? {};
    this.timeoutMs = config.timeoutMs ?? 60000;
    this.fetchFn = fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    if (config.oauth) {
      const oauthConfig: McpOAuthConfig = typeof config.oauth === 'object' ? config.oauth : {};
      this.oauth = new McpOAuth(config.url, oauthConfig, { fetchFn: this.fetchFn, ...(oauthDeps ?? {}) });
    }
  }

  get connected(): boolean {
    return this.connectedFlag;
  }

  get error(): string {
    return this.lastError;
  }

  private async authHeaders(forceRefresh = false): Promise<Record<string, string>> {
    if (!this.oauth) return {};
    const header = await this.oauth.getAuthorizationHeader(forceRefresh);
    return header ? { authorization: header } : {};
  }

  async connect(): Promise<void> {
    try {
      this.abort = new AbortController();
      const auth = await this.authHeaders(false);
      const res = await this.fetchFn(this.url, {
        method: 'GET',
        headers: {
          accept: 'text/event-stream',
          'cache-control': 'no-cache',
          ...this.headers,
          ...auth,
        },
        signal: this.abort.signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        const snippet = text.replace(/\s+/g, ' ').trim().slice(0, 200);
        throw new Error(`MCP SSE 连接失败：HTTP ${res.status}${snippet ? `：${snippet}` : ''}`);
      }
      if (!res.body) throw new Error('MCP SSE 连接失败：响应没有事件流');
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(
          () => {
            if (settled) return;
            settled = true;
            reject(new Error('MCP SSE：等待 endpoint 事件超时'));
          },
          Math.min(this.timeoutMs, 15000),
        );
        this.endpointWaiters.push({
          resolve: () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve();
          },
          reject: (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(err);
          },
        });
        void this.consumeStream(res.body!, this.abort!.signal).catch((err) => {
          if (!this.abort?.signal.aborted) this.lastError = errorMessage(err);
        });
      });
      await this.request(
        'initialize',
        {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'mogong', version: VERSION },
        },
        Math.min(this.timeoutMs, 15000),
      );
      await this.notify('notifications/initialized', {});
      this.connectedFlag = true;
    } catch (err) {
      this.lastError = errorMessage(err);
      this.connectedFlag = false;
      this.abort?.abort();
      this.rejectAll(new Error(this.lastError));
      for (const w of this.endpointWaiters) w.reject(new Error(this.lastError));
      this.endpointWaiters = [];
      throw new Error(this.lastError);
    }
  }

  private rejectAll(err: Error): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  private async consumeStream(body: ReadableStream<Uint8Array>, signal: AbortSignal): Promise<void> {
    try {
      for await (const sse of parseSSE(body, signal)) {
        const data = sse.data.trim();
        if (!data) continue;
        if (sse.event === 'endpoint') {
          try {
            this.endpointUrl = new URL(data, this.url).toString();
          } catch {
            this.lastError = `MCP SSE：无效的 endpoint 事件：${data.slice(0, 200)}`;
          }
          for (const w of this.endpointWaiters) w.resolve();
          this.endpointWaiters = [];
          continue;
        }
        if (sse.event && sse.event !== 'message') continue;
        let msg: any;
        try {
          msg = JSON.parse(data);
        } catch {
          continue;
        }
        this.handleMessage(msg);
      }
      if (!signal.aborted) {
        const err = new Error('MCP SSE 事件流已结束');
        for (const w of this.endpointWaiters) w.reject(err);
        this.endpointWaiters = [];
        this.rejectAll(err);
      }
    } catch (err) {
      if (signal.aborted) return;
      const e = err instanceof Error ? err : new Error(String(err));
      this.lastError = e.message;
      for (const w of this.endpointWaiters) w.reject(e);
      this.endpointWaiters = [];
      this.rejectAll(e);
      throw e;
    }
  }

  private handleMessage(msg: any): void {
    if (!msg || typeof msg !== 'object') return;
    const hasId = msg.id !== undefined && msg.id !== null;
    if (typeof msg.method === 'string' && hasId) {
      // 服务端发来的请求（ping / 其他）
      const reply =
        msg.method === 'ping'
          ? { jsonrpc: '2.0', id: msg.id, result: {} }
          : { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
      void this.postRaw(reply).catch(() => {});
      return;
    }
    if (hasId && ('result' in msg || 'error' in msg)) {
      const id = Number(msg.id);
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      clearTimeout(p.timer);
      if (msg.error) {
        p.reject(new Error(`MCP 错误（${p.method}）：${msg.error.message ?? JSON.stringify(msg.error)}`));
      } else {
        p.resolve(msg.result);
      }
    }
  }

  private async postRaw(msg: unknown, forceAuth = false): Promise<void> {
    if (!this.endpointUrl) throw new Error('MCP SSE：尚未收到 endpoint 事件');
    const auth = await this.authHeaders(forceAuth);
    const res = await this.fetchFn(this.endpointUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', ...this.headers, ...auth },
      body: JSON.stringify(msg),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const snippet = text.replace(/\s+/g, ' ').trim().slice(0, 200);
      throw new Error(`MCP SSE POST 失败：HTTP ${res.status}${snippet ? `：${snippet}` : ''}`);
    }
    await res.text().catch(() => {});
  }

  private async postWithAuthRetry(msg: unknown): Promise<void> {
    try {
      await this.postRaw(msg);
    } catch (err) {
      if (this.oauth && /HTTP 401/.test(errorMessage(err))) {
        this.oauth.invalidate();
        await this.postRaw(msg, true);
        return;
      }
      throw err;
    }
  }

  private notify(method: string, params: unknown): Promise<void> {
    return this.postWithAuthRetry({ jsonrpc: '2.0', method, params });
  }

  private request(method: string, params: unknown, timeoutMs?: number): Promise<any> {
    if (!this.endpointUrl) {
      return Promise.reject(new Error(this.lastError || `MCP server "${this.name}" 未连接`));
    }
    const id = this.nextId++;
    const timeout = timeoutMs ?? this.timeoutMs;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP 请求超时（${method}，${timeout}ms）`));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer, method });
      this.postWithAuthRetry({ jsonrpc: '2.0', id, method, params }).catch((err) => {
        const p = this.pending.get(id);
        if (!p) return;
        this.pending.delete(id);
        clearTimeout(p.timer);
        p.reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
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
    return parseCallToolResult(res);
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
    this.connectedFlag = false;
    this.abort?.abort();
    this.abort = undefined;
    this.endpointUrl = undefined;
    this.rejectAll(new Error(`MCP server "${this.name}" 已关闭`));
  }
}
