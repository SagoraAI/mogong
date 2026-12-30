import { errorMessage, isAbortError } from '../core/errors.js';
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

export interface McpHttpClientConfig {
  url: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  oauth?: boolean | McpOAuthConfig;
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: unknown;
  result?: any;
  error?: { code?: number; message?: string };
  method?: string;
}

/**
 * MCP Streamable HTTP 客户端（server 配置 `type: "http"` + `url`）：
 * 每条 JSON-RPC 消息一次 POST，响应可以是 application/json 或 text/event-stream（SSE）。
 * initialize 返回的 Mcp-Session-Id 会随后的所有请求带上；close() 时发送 DELETE 终止会话。
 */
export class McpHttpClient implements McpConnection {
  readonly name: string;
  private readonly url: string;
  private readonly headers: Record<string, string>;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly oauth?: McpOAuth;
  private nextId = 1;
  private sessionId?: string;
  private connectedFlag = false;
  private lastError = '';

  constructor(name: string, config: McpHttpClientConfig, fetchFn?: typeof fetch, oauthDeps?: OAuthDeps) {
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

  private async authHeaders(forceRefresh = false): Promise<Record<string, string>> {
    if (!this.oauth) return {};
    const header = await this.oauth.getAuthorizationHeader(forceRefresh);
    return header ? { authorization: header } : {};
  }

  get connected(): boolean {
    return this.connectedFlag;
  }

  get error(): string {
    return this.lastError;
  }

  async connect(): Promise<void> {
    try {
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
    const sid = this.sessionId;
    this.sessionId = undefined;
    if (!sid) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    try {
      const auth = await this.authHeaders().catch(() => ({}));
      await this.fetchFn(this.url, {
        method: 'DELETE',
        headers: { ...this.headers, ...auth, 'mcp-session-id': sid },
        signal: controller.signal,
      });
    } catch {
      /* 终止会话是尽力而为 */
    } finally {
      clearTimeout(timer);
    }
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...this.headers,
    };
    if (this.sessionId) headers['mcp-session-id'] = this.sessionId;
    return headers;
  }

  private async notify(method: string, params: unknown): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(this.timeoutMs, 15000));
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const auth = await this.authHeaders(attempt > 0);
        const res = await this.fetchFn(this.url, {
          method: 'POST',
          headers: { ...this.buildHeaders(), ...auth },
          body: JSON.stringify({ jsonrpc: '2.0', method, params }),
          signal: controller.signal,
        });
        if (res.status === 401 && this.oauth && attempt === 0) {
          this.oauth.invalidate();
          await res.text().catch(() => {});
          continue;
        }
        const sid = res.headers.get('mcp-session-id');
        if (sid) this.sessionId = sid;
        try {
          await res.text();
        } catch {
          /* ignore */
        }
        return;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  private async request(method: string, params: unknown, timeoutMs?: number): Promise<any> {
    const timeout = timeoutMs ?? this.timeoutMs;
    const id = this.nextId++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      let res: Response | undefined;
      for (let attempt = 0; attempt < 2; attempt++) {
        const auth = await this.authHeaders(attempt > 0);
        res = await this.fetchFn(this.url, {
          method: 'POST',
          headers: { ...this.buildHeaders(), ...auth },
          body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
          signal: controller.signal,
        });
        if (res.status === 401 && this.oauth && attempt === 0) {
          this.oauth.invalidate();
          await res.text().catch(() => {});
          res = undefined;
          continue;
        }
        break;
      }
      if (!res) throw new Error(`MCP HTTP 请求失败（${method}）：认证未通过`);
      const sid = res.headers.get('mcp-session-id');
      if (sid) this.sessionId = sid;
      if (!res.ok) {
        let text = '';
        try {
          text = await res.text();
        } catch {
          /* ignore */
        }
        const snippet = text.replace(/\s+/g, ' ').trim().slice(0, 200);
        throw new Error(`MCP HTTP ${res.status}（${method}）${snippet ? `：${snippet}` : ''}`);
      }
      const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
      if (contentType.includes('text/event-stream') && res.body) {
        for await (const sse of parseSSE(res.body, controller.signal)) {
          const data = sse.data.trim();
          if (!data) continue;
          let msg: JsonRpcResponse;
          try {
            msg = JSON.parse(data) as JsonRpcResponse;
          } catch {
            continue;
          }
          if (msg.id === id && ('result' in msg || 'error' in msg)) {
            if (msg.error) throw new Error(`MCP 错误（${method}）：${msg.error.message ?? JSON.stringify(msg.error)}`);
            return msg.result;
          }
        }
        throw new Error(`MCP HTTP：SSE 流已结束但未收到 ${method} 的响应`);
      }
      // 非 SSE：单个 JSON-RPC 响应（或直接的结果对象）
      let body: any;
      try {
        body = await res.json();
      } catch {
        throw new Error(`MCP HTTP：响应不是合法 JSON（${method}）`);
      }
      if (body && typeof body === 'object' && 'jsonrpc' in body) {
        if (body.error) throw new Error(`MCP 错误（${method}）：${body.error.message ?? JSON.stringify(body.error)}`);
        return body.result;
      }
      return body;
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) {
        throw new Error(`MCP HTTP 请求超时或已中断（${method}，${timeout}ms）`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}
