import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AcpServer } from '../src/acp/server.js';

interface Harness {
  server: AcpServer;
  runPromise: Promise<number>;
  messages: any[];
  send: (msg: unknown) => void;
  waitFor: (pred: (msg: any) => boolean, count?: number, timeoutMs?: number) => Promise<any>;
  end: () => Promise<number>;
}

function startHarness(cwd: string, home: string): Harness {
  const input = new PassThrough();
  const output = new PassThrough();
  const stderr = new PassThrough();
  const server = new AcpServer({
    cwd,
    env: { ...process.env, MOGONG_HOME: home },
    stdin: input,
    stdout: output,
    stderr,
  });
  const messages: any[] = [];
  const waiters: Array<{ pred: (m: any) => boolean; count: number; resolve: (m: any) => void }> = [];
  let buf = '';
  output.on('data', (chunk: Buffer) => {
    buf += chunk.toString('utf8');
    for (let idx = buf.indexOf('\n'); idx !== -1; idx = buf.indexOf('\n')) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      messages.push(msg);
      for (let i = waiters.length - 1; i >= 0; i--) {
        const w = waiters[i]!;
        if (w.pred(msg) && messages.filter(w.pred).length >= w.count) {
          waiters.splice(i, 1);
          w.resolve(msg);
        }
      }
    }
  });
  const runPromise = server.run();
  return {
    server,
    runPromise,
    messages,
    send: (msg) => input.write(`${JSON.stringify(msg)}\n`),
    waitFor: (pred, count = 1, timeoutMs = 8000) => {
      const existing = messages.filter(pred);
      if (existing.length >= count) return Promise.resolve(existing[count - 1]);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`等待消息超时；已收到：${JSON.stringify(messages).slice(0, 2000)}`));
        }, timeoutMs);
        waiters.push({
          pred,
          count,
          resolve: (m) => {
            clearTimeout(timer);
            resolve(m);
          },
        });
      });
    },
    end: async () => {
      input.end();
      return await runPromise;
    },
  };
}

function writeMockProject(
  root: string,
  script: unknown[],
  extraSettings: Record<string, unknown> = {},
): {
  cwd: string;
  home: string;
} {
  const cwd = path.join(root, 'proj');
  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(cwd, '.mogong'), { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(
    path.join(cwd, '.mogong', 'settings.json'),
    JSON.stringify({
      provider: 'mock',
      model: 'mock',
      providers: { mock: { type: 'mock', script } },
      ...extraSettings,
    }),
  );
  return { cwd, home };
}

let savedHome: string | undefined;
let tmpRoot: string;

beforeEach(() => {
  savedHome = process.env.MOGONG_HOME;
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mogong-acp-'));
});

afterEach(() => {
  if (savedHome === undefined) delete process.env.MOGONG_HOME;
  else process.env.MOGONG_HOME = savedHome;
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe('ACP 服务端（stdio JSON-RPC）', () => {
  it('initialize / session/new / session/prompt（含授权与工具调用）/ 错误处理', async () => {
    const { cwd, home } = writeMockProject(tmpRoot, [
      { toolUse: [{ name: 'Write', input: { file_path: 'acp-out.txt', content: 'hello from acp' } }] },
      { text: '写入完成' },
    ]);
    process.env.MOGONG_HOME = home;
    const h = startHarness(cwd, home);

    h.send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'test-client', version: '0.1' } },
    });
    const init = await h.waitFor((m) => m.id === 1);
    expect(init.result.protocolVersion).toBe(1);
    expect(init.result.agentCapabilities.loadSession).toBe(false);
    expect(init.result.agentInfo).toMatchObject({ name: 'mogong' });

    h.send({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd, mcpServers: [] } });
    const created = await h.waitFor((m) => m.id === 2);
    const sessionId: string = created.result.sessionId;
    expect(sessionId).toMatch(/^sess_/);

    h.send({
      jsonrpc: '2.0',
      id: 3,
      method: 'session/prompt',
      params: { sessionId, prompt: [{ type: 'text', text: '帮我写一个文件' }] },
    });

    // 默认权限模式下 Write 需要授权：服务端向客户端发 session/request_permission
    const perm = await h.waitFor((m) => m.method === 'session/request_permission');
    expect(perm.params.sessionId).toBe(sessionId);
    expect(perm.params.toolCall.title).toContain('Write');
    expect(perm.params.options.map((o: any) => o.optionId)).toContain('allow_once');
    h.send({
      jsonrpc: '2.0',
      id: perm.id,
      result: { outcome: { outcome: 'selected', optionId: 'allow_once' } },
    });

    const done = await h.waitFor((m) => m.id === 3);
    expect(done.result).toEqual({ stopReason: 'end_turn' });
    expect(fs.readFileSync(path.join(cwd, 'acp-out.txt'), 'utf8')).toBe('hello from acp');

    const updates = h.messages.filter((m) => m.method === 'session/update').map((m) => m.params.update);
    expect(updates.some((u: any) => u.sessionUpdate === 'tool_call' && u.kind === 'edit')).toBe(true);
    expect(updates.some((u: any) => u.sessionUpdate === 'tool_call_update' && u.status === 'completed')).toBe(true);
    const text = updates
      .filter((u: any) => u.sessionUpdate === 'agent_message_chunk')
      .map((u: any) => u.content?.text ?? '')
      .join('');
    expect(text).toContain('写入完成');

    // 未知会话与空 prompt 返回 JSON-RPC 错误
    h.send({
      jsonrpc: '2.0',
      id: 4,
      method: 'session/prompt',
      params: { sessionId: 'nope', prompt: [{ type: 'text', text: 'x' }] },
    });
    const err1 = await h.waitFor((m) => m.id === 4);
    expect(err1.error.code).toBe(-32602);
    h.send({ jsonrpc: '2.0', id: 5, method: 'session/prompt', params: { sessionId, prompt: [] } });
    const err2 = await h.waitFor((m) => m.id === 5);
    expect(err2.error.code).toBe(-32602);

    h.send({ jsonrpc: '2.0', id: 6, method: 'no/such/method', params: {} });
    const err3 = await h.waitFor((m) => m.id === 6);
    expect(err3.error.code).toBe(-32601);

    expect(await h.end()).toBe(0);
  });

  it('acceptEdits 模式下无需客户端授权即可执行写操作', async () => {
    const { cwd, home } = writeMockProject(
      tmpRoot,
      [{ toolUse: [{ name: 'Write', input: { file_path: 'auto.txt', content: 'auto written' } }] }, { text: '好了' }],
      { permissions: { defaultMode: 'acceptEdits' } },
    );
    process.env.MOGONG_HOME = home;
    const h = startHarness(cwd, home);

    h.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } });
    await h.waitFor((m) => m.id === 1);
    h.send({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd, mcpServers: [] } });
    const sessionId = (await h.waitFor((m) => m.id === 2)).result.sessionId;
    h.send({
      jsonrpc: '2.0',
      id: 3,
      method: 'session/prompt',
      params: { sessionId, prompt: [{ type: 'text', text: '写文件' }] },
    });
    const done = await h.waitFor((m) => m.id === 3);
    expect(done.result).toEqual({ stopReason: 'end_turn' });
    expect(fs.readFileSync(path.join(cwd, 'auto.txt'), 'utf8')).toBe('auto written');
    expect(h.messages.some((m) => m.method === 'session/request_permission')).toBe(false);
    expect(await h.end()).toBe(0);
  });
});
