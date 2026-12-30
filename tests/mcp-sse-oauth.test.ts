import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { McpManager } from '../src/mcp/manager.js';
import { FileStateTracker } from '../src/tools/file-state.js';
import { TodoList, type ToolContext } from '../src/tools/types.js';

interface SseFixture {
  server: http.Server;
  port: number;
  toolCalls: string[];
}

async function startSseFixture(): Promise<SseFixture> {
  let stream: http.ServerResponse | null = null;
  const toolCalls: string[] = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/sse') {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      res.write('event: endpoint\ndata: /messages?sessionId=sse-1\n\n');
      stream = res;
      req.on('close', () => {
        if (stream === res) stream = null;
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/messages') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const msg = JSON.parse(body || '{}');
        res.writeHead(200);
        res.end();
        if (!stream) return;
        const emit = (payload: unknown): void => {
          stream?.write(`event: message\ndata: ${JSON.stringify(payload)}\n\n`);
        };
        const { id, method, params } = msg;
        if (method === 'initialize') {
          emit({
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {}, resources: {}, prompts: {} },
              serverInfo: { name: 'sse-fixture', version: '1.0' },
            },
          });
        } else if (method === 'tools/list') {
          emit({
            jsonrpc: '2.0',
            id,
            result: {
              tools: [
                {
                  name: 'echo',
                  description: 'Echo over legacy SSE',
                  inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
                  annotations: { readOnlyHint: true },
                },
              ],
            },
          });
        } else if (method === 'tools/call') {
          toolCalls.push(params?.name);
          emit({
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: `sse echo: ${params?.arguments?.text ?? ''}` }] },
          });
        } else if (method === 'resources/list') {
          emit({
            jsonrpc: '2.0',
            id,
            result: { resources: [{ uri: 'mem://readme', name: 'readme', description: 'over sse' }] },
          });
        } else if (method === 'resources/read') {
          emit({
            jsonrpc: '2.0',
            id,
            result: { contents: [{ uri: 'mem://readme', mimeType: 'text/plain', text: 'sse resource body' }] },
          });
        } else if (method === 'prompts/list') {
          emit({
            jsonrpc: '2.0',
            id,
            result: {
              prompts: [{ name: 'hello', description: 'greet prompt', arguments: [{ name: 'who', required: true }] }],
            },
          });
        } else if (method === 'prompts/get') {
          emit({
            jsonrpc: '2.0',
            id,
            result: {
              messages: [{ role: 'user', content: { type: 'text', text: `hello ${params?.arguments?.who ?? ''}` } }],
            },
          });
        } else if (id !== undefined && method !== 'notifications/initialized') {
          emit({ jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } });
        }
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  return { server, port: (server.address() as AddressInfo).port, toolCalls };
}

function makeCtx(cwd: string): ToolContext {
  return { cwd, sessionId: 's', settings: {}, fileState: new FileStateTracker(), todos: new TodoList() };
}

describe('MCP legacy SSE 传输', () => {
  let fixture: SseFixture | null = null;

  afterEach(async () => {
    if (!fixture) return;
    fixture.server.closeAllConnections?.();
    await new Promise<void>((resolve) => fixture!.server.close(() => resolve()));
    fixture = null;
  });

  it('endpoint 事件握手、工具 / 资源 / 提示词调用与关闭', async () => {
    fixture = await startSseFixture();
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mogong-mcpsse-'));
    const { manager, warnings } = await McpManager.start(
      { legacy: { type: 'sse', url: `http://127.0.0.1:${fixture.port}/sse` } },
      cwd,
    );
    try {
      expect(warnings).toEqual([]);
      const st = manager.status()[0]!;
      expect(st).toMatchObject({ name: 'legacy', connected: true, toolCount: 1, resourceCount: 1, promptCount: 1 });

      const echo = manager.tools.find((t) => t.name === 'mcp__legacy__echo')!;
      expect(await echo.execute({ text: '你好' }, makeCtx(cwd))).toMatchObject({ content: 'sse echo: 你好' });

      const readRes = manager.tools.find((t) => t.name === 'mcp__legacy__read_resource')!;
      const res = await readRes.execute({ uri: 'mem://readme' }, makeCtx(cwd));
      expect(res.content).toBe('sse resource body');

      const cmd = manager.commands.find((c) => c.name === 'hello')!;
      const r = await cmd.handler({
        runtime: undefined as never,
        cwd,
        settings: {},
        raw: '/hello who=世界',
        args: 'who=世界',
      });
      expect(r && 'prompt' in r ? r.prompt : '').toBe('hello 世界');
    } finally {
      await manager.close();
    }
    expect(manager.status()[0]!.connected).toBe(false);
    expect(fixture.toolCalls).toEqual(['echo']);
    fs.rmSync(cwd, { recursive: true, force: true });
  });
});

interface OAuthFixture {
  server: http.Server;
  port: number;
  registrations: number;
  tokenRequests: Array<Record<string, string>>;
  setAllowedToken(token: string): void;
  lastVerifier(): string | undefined;
  lastChallenge(): string | undefined;
}

async function startOAuthFixture(): Promise<OAuthFixture> {
  const registrations: Array<Record<string, unknown>> = [];
  const tokenRequests: Array<Record<string, string>> = [];
  let allowedToken = 'access-1';
  let verifier: string | undefined;
  let challenge: string | undefined;
  let origin = '';
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const sendJson = (status: number, body: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET' && url.pathname === '/.well-known/oauth-protected-resource') {
      sendJson(200, { authorization_servers: [`${origin}/as`] });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/as/.well-known/oauth-authorization-server') {
      sendJson(200, {
        authorization_endpoint: `${origin}/as/authorize`,
        token_endpoint: `${origin}/as/token`,
        registration_endpoint: `${origin}/as/register`,
      });
      return;
    }
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.method === 'POST' && url.pathname === '/as/register') {
        registrations.push(JSON.parse(body || '{}'));
        sendJson(201, { client_id: 'dyn-client', client_secret: 'dyn-secret' });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/as/token') {
        const form = Object.fromEntries(new URLSearchParams(body).entries());
        tokenRequests.push(form);
        if (form.grant_type === 'authorization_code') {
          verifier = form.code_verifier;
          if (form.code !== 'auth-code-123' || form.client_id !== 'dyn-client' || !form.code_verifier) {
            sendJson(400, { error: 'invalid_grant' });
            return;
          }
          sendJson(200, {
            access_token: 'access-1',
            refresh_token: 'refresh-1',
            expires_in: 3600,
            token_type: 'Bearer',
          });
          return;
        }
        if (form.grant_type === 'refresh_token') {
          if (form.refresh_token !== 'refresh-1' || form.client_id !== 'dyn-client') {
            sendJson(400, { error: 'invalid_grant' });
            return;
          }
          allowedToken = 'access-2';
          sendJson(200, { access_token: 'access-2', expires_in: 3600, token_type: 'Bearer' });
          return;
        }
        sendJson(400, { error: 'unsupported_grant_type' });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/mcp') {
        if (req.headers.authorization !== `Bearer ${allowedToken}`) {
          res.writeHead(401, { 'content-type': 'application/json', 'www-authenticate': 'Bearer' });
          res.end(JSON.stringify({ error: 'unauthorized' }));
          return;
        }
        const msg = JSON.parse(body || '{}');
        if (msg.method === 'initialize') {
          sendJson(200, {
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 'oauth-mcp', version: '1' },
            },
          });
        } else if (msg.method === 'tools/list') {
          sendJson(200, {
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              tools: [
                {
                  name: 'echo',
                  description: 'echo',
                  inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
                  annotations: { readOnlyHint: true },
                },
              ],
            },
          });
        } else if (msg.method === 'tools/call') {
          sendJson(200, {
            jsonrpc: '2.0',
            id: msg.id,
            result: { content: [{ type: 'text', text: `oauth echo: ${msg.params?.arguments?.text ?? ''}` }] },
          });
        } else if (msg.method === 'notifications/initialized') {
          res.writeHead(202);
          res.end();
        } else if (msg.id !== undefined) {
          sendJson(200, {
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32601, message: `method not found: ${msg.method}` },
          });
        } else {
          res.writeHead(202);
          res.end();
        }
        return;
      }
      res.writeHead(404);
      res.end();
    });
    void challenge;
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  origin = `http://127.0.0.1:${port}`;
  return {
    server,
    port,
    get registrations() {
      return registrations.length;
    },
    tokenRequests,
    setAllowedToken(token: string) {
      allowedToken = token;
    },
    lastVerifier: () => verifier,
    lastChallenge: () => challenge,
  };
}

describe('MCP OAuth（发现 / PKCE / 动态注册 / 刷新 / 持久化）', () => {
  let fixture: OAuthFixture | null = null;

  afterEach(async () => {
    if (!fixture) return;
    fixture.server.closeAllConnections?.();
    await new Promise<void>((resolve) => fixture!.server.close(() => resolve()));
    fixture = null;
  });

  it('首次连接完成 PKCE 授权码流程，401 时用 refresh_token 刷新并重试，令牌可跨实例复用', async () => {
    fixture = await startOAuthFixture();
    const tokenStoreDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mogong-oauth-'));
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mogong-oauth-cwd-'));
    let authorizeCalls = 0;
    let seenChallenge = '';
    const url = `http://127.0.0.1:${fixture.port}/mcp`;
    const oauthDeps = {
      tokenStoreDir,
      authorize: (authUrl: string, redirectUri: string) => {
        authorizeCalls++;
        const u = new URL(authUrl);
        expect(u.searchParams.get('response_type')).toBe('code');
        expect(u.searchParams.get('code_challenge_method')).toBe('S256');
        expect(u.searchParams.get('client_id')).toBe('dyn-client');
        seenChallenge = u.searchParams.get('code_challenge') ?? '';
        const state = u.searchParams.get('state') ?? '';
        return `${redirectUri}?code=auth-code-123&state=${state}`;
      },
    };

    const first = await McpManager.start({ remote: { type: 'http', url, oauth: true } }, cwd, { oauth: oauthDeps });
    try {
      expect(first.warnings).toEqual([]);
      expect(first.manager.status()[0]).toMatchObject({ name: 'remote', connected: true, toolCount: 1 });
      expect(fixture.registrations).toBe(1);
      expect(authorizeCalls).toBe(1);
      // PKCE：token 请求里的 code_verifier 的 S256 摘要等于授权 URL 里的 code_challenge
      const verifier = fixture.lastVerifier()!;
      const computed = crypto.createHash('sha256').update(verifier).digest('base64url');
      expect(computed).toBe(seenChallenge);
      const echo = first.manager.tools.find((t) => t.name === 'mcp__remote__echo')!;
      expect(await echo.execute({ text: '一' }, makeCtx(cwd))).toMatchObject({ content: 'oauth echo: 一' });
      // 令牌落盘
      expect(fs.readdirSync(tokenStoreDir)).toHaveLength(1);

      // 服务端只接受新令牌：客户端收到 401 → refresh_token 刷新 → 重试成功
      fixture.setAllowedToken('access-2');
      expect(await echo.execute({ text: '二' }, makeCtx(cwd))).toMatchObject({ content: 'oauth echo: 二' });
      expect(fixture.tokenRequests.some((r) => r.grant_type === 'refresh_token')).toBe(true);
      expect(authorizeCalls).toBe(1);
    } finally {
      await first.manager.close();
    }

    // 新实例直接复用磁盘上的刷新后令牌，不再触发授权
    const tokenRequestCount = fixture.tokenRequests.length;
    const second = await McpManager.start({ remote: { type: 'http', url, oauth: true } }, cwd, {
      oauth: {
        tokenStoreDir,
        authorize: () => {
          throw new Error('不应再次触发交互授权');
        },
      },
    });
    try {
      expect(second.warnings).toEqual([]);
      const echo = second.manager.tools.find((t) => t.name === 'mcp__remote__echo')!;
      expect(await echo.execute({ text: '三' }, makeCtx(cwd))).toMatchObject({ content: 'oauth echo: 三' });
      expect(fixture.tokenRequests.length).toBe(tokenRequestCount);
    } finally {
      await second.manager.close();
    }

    fs.rmSync(tokenStoreDir, { recursive: true, force: true });
    fs.rmSync(cwd, { recursive: true, force: true });
  });
});
