import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { McpManager } from '../src/mcp/manager.js';
import { FileStateTracker } from '../src/tools/file-state.js';
import { TodoList, type ToolContext } from '../src/tools/types.js';

let server: http.Server;
let port: number;
let requests: Array<{ method?: string; session?: string | string[]; msg: any }> = [];

beforeEach(async () => {
  requests = [];
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.method === 'DELETE') {
        requests.push({ method: 'DELETE', session: req.headers['mcp-session-id'], msg: null });
        res.writeHead(200);
        res.end();
        return;
      }
      const msg = JSON.parse(body || '{}');
      requests.push({ method: req.method, session: req.headers['mcp-session-id'], msg });
      if (msg.method === 'initialize') {
        res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-1' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 'http-fixture', version: '1.0' },
            },
          }),
        );
      } else if (msg.method === 'notifications/initialized') {
        res.writeHead(202);
        res.end();
      } else if (msg.method === 'tools/list') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              tools: [
                {
                  name: 'echo',
                  description: 'Echo over HTTP',
                  inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
                  annotations: { readOnlyHint: true },
                },
                { name: 'stream', description: 'SSE reply', inputSchema: { type: 'object', properties: {} } },
              ],
            },
          }),
        );
      } else if (msg.method === 'tools/call') {
        const name = msg.params?.name;
        if (name === 'echo') {
          // 以 SSE 流回应（Streamable HTTP 的常见做法），并夹带一条服务端通知
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: {} })}\n\n`);
          res.write(
            `data: ${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { content: [{ type: 'text', text: `echo: ${msg.params.arguments?.text ?? ''}` }] },
            })}\n\n`,
          );
          res.end();
        } else {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { content: [{ type: 'text', text: 'boom' }], isError: true },
            }),
          );
        }
      } else if (msg.method === 'resources/list') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: { resources: [{ uri: 'http://res/1', name: 'r1', description: 'HTTP resource' }] },
          }),
        );
      } else if (msg.method === 'resources/read') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: { contents: [{ uri: msg.params?.uri, mimeType: 'text/plain', text: 'http resource body' }] },
          }),
        );
      } else if (msg.method === 'prompts/list') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: { prompts: [{ name: 'hp', description: 'HTTP prompt', arguments: [{ name: 'x' }] }] },
          }),
        );
      } else if (msg.method === 'prompts/get') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              messages: [
                { role: 'user', content: { type: 'text', text: `http prompt ${msg.params?.arguments?.x ?? ''}` } },
              ],
            },
          }),
        );
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method not found' } }));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  port = (server.address() as AddressInfo).port;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function makeCtx(cwd: string): ToolContext {
  return { cwd, sessionId: 's', settings: {}, fileState: new FileStateTracker(), todos: new TodoList() };
}

describe('MCP Streamable HTTP 传输', () => {
  it('initialize 会话头、工具发现、JSON 与 SSE 两种响应调用、close 发送 DELETE', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mogong-mcph-'));
    const { manager, warnings } = await McpManager.start(
      { remote: { type: 'http', url: `http://127.0.0.1:${port}/mcp` } },
      cwd,
    );
    try {
      expect(warnings).toEqual([]);
      expect(manager.status()[0]).toMatchObject({ name: 'remote', connected: true, toolCount: 2 });

      const echo = manager.tools.find((t) => t.name === 'mcp__remote__echo')!;
      const stream = manager.tools.find((t) => t.name === 'mcp__remote__stream')!;
      expect(echo.readOnly).toBe(true);

      const ctx = makeCtx(cwd);
      const r1 = await echo.execute({ text: '你好' }, ctx);
      expect(r1).toMatchObject({ content: 'echo: 你好' });
      expect(r1.isError).toBeFalsy();

      const r2 = await stream.execute({}, ctx);
      expect(r2).toMatchObject({ content: 'boom', isError: true });

      // resources / prompts 经 Streamable HTTP 同样可用
      expect(manager.status()[0]).toMatchObject({ resourceCount: 1, promptCount: 1 });
      const readRes = manager.tools.find((t) => t.name === 'mcp__remote__read_resource')!;
      expect(await readRes.execute({ uri: 'http://res/1' }, ctx)).toMatchObject({ content: 'http resource body' });
      const cmd = manager.commands.find((c) => c.name === 'hp')!;
      const promptRes = await cmd.handler({
        runtime: undefined as never,
        cwd,
        settings: {},
        raw: '/hp x=1',
        args: 'x=1',
      });
      expect(promptRes && 'prompt' in promptRes ? promptRes.prompt : '').toBe('http prompt 1');

      // initialize 之后的所有请求都带上 Mcp-Session-Id
      const afterInit = requests.filter((r) => r.msg?.method !== 'initialize' && r.method !== 'DELETE');
      expect(afterInit.length).toBeGreaterThan(0);
      expect(afterInit.every((r) => r.session === 'sess-1')).toBe(true);
    } finally {
      await manager.close();
    }
    expect(requests.some((r) => r.method === 'DELETE' && r.session === 'sess-1')).toBe(true);
    expect(manager.status()[0]!.connected).toBe(false);
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it('HTTP server 不可达时只告警，不阻塞', async () => {
    const { manager, warnings } = await McpManager.start(
      { bad: { type: 'http', url: 'http://127.0.0.1:1/unreachable', timeoutMs: 2000 } },
      process.cwd(),
    );
    try {
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('bad');
      expect(manager.status()[0]).toMatchObject({ name: 'bad', connected: false });
    } finally {
      await manager.close();
    }
  });
});
