import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AcpServer } from '../src/acp/server.js';
import { projectSessionsDir } from '../src/session/store.js';

interface Harness {
  server: AcpServer;
  runPromise: Promise<number>;
  messages: any[];
  send: (msg: unknown) => void;
  waitFor: (pred: (msg: any) => boolean, count?: number, timeoutMs?: number) => Promise<any>;
  /** 等客户端请求 `id` 的响应（带 result/error）；服务端也会用相同数字 id 向客户端发请求，需按方向区分 */
  waitResponse: (id: number, timeoutMs?: number) => Promise<any>;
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
  const waitFor: Harness['waitFor'] = (pred, count = 1, timeoutMs = 8000) => {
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
  };
  return {
    server,
    runPromise,
    messages,
    send: (msg) => input.write(`${JSON.stringify(msg)}\n`),
    waitFor,
    waitResponse: (id, timeoutMs = 8000) => waitFor((m) => m.id === id && m.method === undefined, 1, timeoutMs),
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
    const init = await h.waitResponse(1);
    expect(init.result.protocolVersion).toBe(1);
    expect(init.result.agentCapabilities.loadSession).toBe(true);
    expect(init.result.agentInfo).toMatchObject({ name: 'mogong' });

    h.send({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd, mcpServers: [] } });
    const created = await h.waitResponse(2);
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

    const done = await h.waitResponse(3);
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
    const err1 = await h.waitResponse(4);
    expect(err1.error.code).toBe(-32602);
    h.send({ jsonrpc: '2.0', id: 5, method: 'session/prompt', params: { sessionId, prompt: [] } });
    const err2 = await h.waitResponse(5);
    expect(err2.error.code).toBe(-32602);

    h.send({ jsonrpc: '2.0', id: 6, method: 'no/such/method', params: {} });
    const err3 = await h.waitResponse(6);
    expect(err3.error.code).toBe(-32601);

    // 客户端未声明 terminal 能力：服务端不会调用 terminal/* 客户端方法
    expect(h.messages.some((m) => typeof m.method === 'string' && m.method.startsWith('terminal/'))).toBe(false);
    // 也未声明 fs 能力：不会调用 fs/* 客户端方法
    expect(h.messages.some((m) => typeof m.method === 'string' && m.method.startsWith('fs/'))).toBe(false);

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
    await h.waitResponse(1);
    h.send({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd, mcpServers: [] } });
    const sessionId = (await h.waitResponse(2)).result.sessionId;
    h.send({
      jsonrpc: '2.0',
      id: 3,
      method: 'session/prompt',
      params: { sessionId, prompt: [{ type: 'text', text: '写文件' }] },
    });
    const done = await h.waitResponse(3);
    expect(done.result).toEqual({ stopReason: 'end_turn' });
    expect(fs.readFileSync(path.join(cwd, 'auto.txt'), 'utf8')).toBe('auto written');
    expect(h.messages.some((m) => m.method === 'session/request_permission')).toBe(false);
    expect(await h.end()).toBe(0);
  });

  it('客户端声明 terminal 能力时，Bash 通过客户端终端（terminal/*）执行', async () => {
    const { cwd, home } = writeMockProject(tmpRoot, [
      { toolUse: [{ name: 'Bash', input: { command: 'echo hello-acp' } }] },
      { text: '跑完了' },
    ]);
    process.env.MOGONG_HOME = home;
    const h = startHarness(cwd, home);

    h.send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: 1, clientCapabilities: { terminal: true } },
    });
    await h.waitResponse(1);
    h.send({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd, mcpServers: [] } });
    const sessionId: string = (await h.waitResponse(2)).result.sessionId;
    h.send({
      jsonrpc: '2.0',
      id: 3,
      method: 'session/prompt',
      params: { sessionId, prompt: [{ type: 'text', text: '跑个命令' }] },
    });

    const perm = await h.waitFor((m) => m.method === 'session/request_permission');
    h.send({ jsonrpc: '2.0', id: perm.id, result: { outcome: { outcome: 'selected', optionId: 'allow_once' } } });

    // terminal/create：命令按平台外壳包装（POSIX: bash -c）
    const create = await h.waitFor((m) => m.method === 'terminal/create');
    expect(create.params.sessionId).toBe(sessionId);
    expect(create.params.cwd).toBe(cwd);
    if (process.platform === 'win32') {
      expect(create.params.command).toMatch(/cmd/i);
      expect(create.params.args.slice(-2)).toEqual(['/c', 'echo hello-acp']);
    } else {
      expect(create.params.command).toBe('/bin/bash');
      expect(create.params.args).toEqual(['-c', 'echo hello-acp']);
    }
    expect(create.params.env.some((e: any) => e.name === 'MOGONG_SESSION_ID' && e.value === sessionId)).toBe(true);
    h.send({ jsonrpc: '2.0', id: create.id, result: { terminalId: 'term-1' } });

    const wait = await h.waitFor((m) => m.method === 'terminal/wait_for_exit');
    expect(wait.params).toEqual({ sessionId, terminalId: 'term-1' });
    h.send({ jsonrpc: '2.0', id: wait.id, result: { exitCode: 0, signal: null } });

    const out = await h.waitFor((m) => m.method === 'terminal/output');
    expect(out.params).toEqual({ sessionId, terminalId: 'term-1' });
    h.send({
      jsonrpc: '2.0',
      id: out.id,
      result: { output: 'hello-acp\n', truncated: false, exitStatus: { exitCode: 0 } },
    });

    const done = await h.waitResponse(3);
    expect(done.result).toEqual({ stopReason: 'end_turn' });

    const release = await h.waitFor((m) => m.method === 'terminal/release');
    expect(release.params).toEqual({ sessionId, terminalId: 'term-1' });
    h.send({ jsonrpc: '2.0', id: release.id, result: {} });

    const updates = h.messages.filter((m) => m.method === 'session/update').map((m) => m.params.update);
    const toolEnd = updates.find((u: any) => u.sessionUpdate === 'tool_call_update' && u.status === 'completed');
    expect(toolEnd.content[0].content.text).toContain('Exit code: 0');
    expect(toolEnd.content[0].content.text).toContain('hello-acp');
    // 工具没有在服务端本地执行：工作目录里不会出现命令产物，这里用无本地 Bash 请求间接确认
    expect(updates.some((u: any) => u.sessionUpdate === 'tool_call' && u.kind === 'execute')).toBe(true);
    expect(await h.end()).toBe(0);
  });

  it('客户端终端超时会 kill 并返回超时说明', async () => {
    const { cwd, home } = writeMockProject(tmpRoot, [
      { toolUse: [{ name: 'Bash', input: { command: 'sleep 100', timeout: 1000 } }] },
      { text: '超时了' },
    ]);
    process.env.MOGONG_HOME = home;
    const h = startHarness(cwd, home);

    h.send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: 1, clientCapabilities: { terminal: true } },
    });
    await h.waitResponse(1);
    h.send({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd, mcpServers: [] } });
    const sessionId: string = (await h.waitResponse(2)).result.sessionId;
    h.send({
      jsonrpc: '2.0',
      id: 3,
      method: 'session/prompt',
      params: { sessionId, prompt: [{ type: 'text', text: '跑个慢命令' }] },
    });

    const perm = await h.waitFor((m) => m.method === 'session/request_permission');
    h.send({ jsonrpc: '2.0', id: perm.id, result: { outcome: { outcome: 'selected', optionId: 'allow_once' } } });

    const create = await h.waitFor((m) => m.method === 'terminal/create');
    h.send({ jsonrpc: '2.0', id: create.id, result: { terminalId: 'term-2' } });

    // 第一次 wait_for_exit 不响应，模拟命令卡住；等超时后服务端发 terminal/kill
    const kill = await h.waitFor((m) => m.method === 'terminal/kill');
    expect(kill.params).toEqual({ sessionId, terminalId: 'term-2' });
    h.send({ jsonrpc: '2.0', id: kill.id, result: {} });

    // kill 之后重发 wait_for_exit，这次给出被信号终止的退出状态
    const wait2 = await h.waitFor((m) => m.method === 'terminal/wait_for_exit', 2);
    h.send({ jsonrpc: '2.0', id: wait2.id, result: { exitCode: null, signal: 'SIGKILL' } });

    const out = await h.waitFor((m) => m.method === 'terminal/output');
    h.send({
      jsonrpc: '2.0',
      id: out.id,
      result: { output: 'partial output', truncated: false },
    });

    const done = await h.waitResponse(3);
    expect(done.result).toEqual({ stopReason: 'end_turn' });
    const release = await h.waitFor((m) => m.method === 'terminal/release');
    h.send({ jsonrpc: '2.0', id: release.id, result: {} });

    const updates = h.messages.filter((m) => m.method === 'session/update').map((m) => m.params.update);
    const toolEnd = updates.find((u: any) => u.sessionUpdate === 'tool_call_update');
    expect(toolEnd.status).toBe('failed');
    const text: string = toolEnd.content[0].content.text;
    expect(text).toContain('命令超时（1000 ms）');
    expect(text).toContain('partial output');
    expect(await h.end()).toBe(0);
  });

  it('客户端声明 fs 能力时，Read / Write 走 fs/* 客户端方法', async () => {
    const { cwd, home } = writeMockProject(tmpRoot, [
      { toolUse: [{ name: 'Read', input: { file_path: 'notes.txt' } }] },
      { toolUse: [{ name: 'Write', input: { file_path: 'client-out.txt', content: 'written by client' } }] },
      { text: '完成' },
    ]);
    process.env.MOGONG_HOME = home;
    const h = startHarness(cwd, home);

    h.send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: true, writeTextFile: true } } },
    });
    await h.waitResponse(1);
    h.send({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd, mcpServers: [] } });
    const sessionId: string = (await h.waitResponse(2)).result.sessionId;
    h.send({
      jsonrpc: '2.0',
      id: 3,
      method: 'session/prompt',
      params: { sessionId, prompt: [{ type: 'text', text: '读文件再写文件' }] },
    });

    // Read 是只读工具（免授权）：相对路径解析为绝对路径后发 fs/read_text_file
    const read = await h.waitFor((m) => m.method === 'fs/read_text_file');
    expect(read.params).toEqual({ sessionId, path: path.join(cwd, 'notes.txt'), limit: 1500 });
    h.send({ jsonrpc: '2.0', id: read.id, result: { content: '第一行\n第二行\n' } });

    // Write 在默认权限模式下需要客户端授权，批准后才发 fs/write_text_file
    const perm = await h.waitFor((m) => m.method === 'session/request_permission');
    expect(perm.params.toolCall.title).toContain('Write');
    h.send({ jsonrpc: '2.0', id: perm.id, result: { outcome: { outcome: 'selected', optionId: 'allow_once' } } });

    const write = await h.waitFor((m) => m.method === 'fs/write_text_file');
    expect(write.params).toEqual({
      sessionId,
      path: path.join(cwd, 'client-out.txt'),
      content: 'written by client',
    });
    h.send({ jsonrpc: '2.0', id: write.id, result: {} });

    const done = await h.waitResponse(3);
    expect(done.result).toEqual({ stopReason: 'end_turn' });

    const updates = h.messages.filter((m) => m.method === 'session/update').map((m) => m.params.update);
    const finished = updates.filter((u: any) => u.sessionUpdate === 'tool_call_update' && u.status === 'completed');
    expect(finished).toHaveLength(2);
    const readText: string = finished[0].content[0].content.text;
    expect(readText).toContain('     1\t第一行');
    expect(readText).toContain('     2\t第二行');
    expect(finished[1].content[0].content.text).toContain('已创建');
    // 写入只发往客户端：服务端本地不落盘
    expect(fs.existsSync(path.join(cwd, 'client-out.txt'))).toBe(false);
    expect(await h.end()).toBe(0);
  });

  it('客户端声明 fs 读写能力时，Edit 通过 fs/read_text_file + fs/write_text_file 完成', async () => {
    const { cwd, home } = writeMockProject(
      tmpRoot,
      [
        {
          toolUse: [
            { name: 'Edit', input: { file_path: 'notes.txt', old_string: '第二行', new_string: '第二行（改）' } },
          ],
        },
        { text: '改完了' },
      ],
      { permissions: { defaultMode: 'acceptEdits' } },
    );
    process.env.MOGONG_HOME = home;
    const h = startHarness(cwd, home);

    h.send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: true, writeTextFile: true } } },
    });
    await h.waitResponse(1);
    h.send({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd, mcpServers: [] } });
    const sessionId: string = (await h.waitResponse(2)).result.sessionId;
    h.send({
      jsonrpc: '2.0',
      id: 3,
      method: 'session/prompt',
      params: { sessionId, prompt: [{ type: 'text', text: '改一下 notes.txt' }] },
    });

    // Edit 先取回完整原文（不带 line/limit）
    const read = await h.waitFor((m) => m.method === 'fs/read_text_file');
    expect(read.params).toEqual({ sessionId, path: path.join(cwd, 'notes.txt') });
    h.send({ jsonrpc: '2.0', id: read.id, result: { content: '第一行\n第二行\n第三行\n' } });

    // 再整文件写回替换结果
    const write = await h.waitFor((m) => m.method === 'fs/write_text_file');
    expect(write.params).toEqual({
      sessionId,
      path: path.join(cwd, 'notes.txt'),
      content: '第一行\n第二行（改）\n第三行\n',
    });
    h.send({ jsonrpc: '2.0', id: write.id, result: {} });

    expect((await h.waitResponse(3)).result).toEqual({ stopReason: 'end_turn' });
    const updates = h.messages.filter((m) => m.method === 'session/update').map((m) => m.params.update);
    const finished = updates.find((u: any) => u.sessionUpdate === 'tool_call_update' && u.status === 'completed');
    const text: string = finished.content[0].content.text;
    expect(text).toContain('已编辑');
    expect(text).toContain('替换 1 处');
    // 客户端侧文件：服务端本地不落盘
    expect(fs.existsSync(path.join(cwd, 'notes.txt'))).toBe(false);
    expect(await h.end()).toBe(0);
  });

  it('只声明 readTextFile 时 Read 走客户端，Write 仍在本地执行', async () => {
    const { cwd, home } = writeMockProject(tmpRoot, [
      { toolUse: [{ name: 'Write', input: { file_path: 'local-out.txt', content: 'written locally' } }] },
      { text: '好了' },
    ]);
    process.env.MOGONG_HOME = home;
    const h = startHarness(cwd, home);

    h.send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: true } } },
    });
    await h.waitResponse(1);
    h.send({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd, mcpServers: [] } });
    const sessionId: string = (await h.waitResponse(2)).result.sessionId;
    h.send({
      jsonrpc: '2.0',
      id: 3,
      method: 'session/prompt',
      params: { sessionId, prompt: [{ type: 'text', text: '写个文件' }] },
    });

    const perm = await h.waitFor((m) => m.method === 'session/request_permission');
    h.send({ jsonrpc: '2.0', id: perm.id, result: { outcome: { outcome: 'selected', optionId: 'allow_once' } } });
    expect((await h.waitResponse(3)).result).toEqual({ stopReason: 'end_turn' });
    expect(fs.readFileSync(path.join(cwd, 'local-out.txt'), 'utf8')).toBe('written locally');
    expect(h.messages.some((m) => typeof m.method === 'string' && m.method.startsWith('fs/'))).toBe(false);
    expect(await h.end()).toBe(0);
  });

  it('session/load 恢复磁盘会话并回放历史，之后可继续对话', async () => {
    const { cwd, home } = writeMockProject(tmpRoot, [{ text: '第一次回答' }, { text: '第二次回答' }]);
    process.env.MOGONG_HOME = home;

    // 第一个服务进程：建会话 + 一轮对话，会话 id 落盘
    const first = startHarness(cwd, home);
    first.send({ jsonrpc: '2.0', id: 1, method: 'session/new', params: { cwd, mcpServers: [] } });
    const sessionId: string = (await first.waitResponse(1)).result.sessionId;
    first.send({
      jsonrpc: '2.0',
      id: 2,
      method: 'session/prompt',
      params: { sessionId, prompt: [{ type: 'text', text: '记住这个词：蓝鲸' }] },
    });
    expect((await first.waitResponse(2)).result).toEqual({ stopReason: 'end_turn' });
    expect(await first.end()).toBe(0);
    expect(fs.existsSync(path.join(projectSessionsDir(cwd), `${sessionId}.jsonl`))).toBe(true);

    // 第二个服务进程：只凭 sessionId 恢复
    const second = startHarness(cwd, home);
    second.send({ jsonrpc: '2.0', id: 1, method: 'session/load', params: { sessionId, cwd, mcpServers: [] } });
    const loaded = await second.waitResponse(1);
    expect(loaded.result).toEqual({});

    const replayed = second.messages.filter((m) => m.method === 'session/update').map((m) => m.params.update);
    const userChunks = replayed.filter((u: any) => u.sessionUpdate === 'user_message_chunk');
    const agentChunks = replayed.filter((u: any) => u.sessionUpdate === 'agent_message_chunk');
    expect(userChunks.map((u: any) => u.content.text).join('')).toContain('蓝鲸');
    expect(agentChunks.map((u: any) => u.content.text).join('')).toContain('第一次回答');
    // 回放通知带的是被恢复会话的 id
    expect(second.messages.every((m) => m.method !== 'session/update' || m.params.sessionId === sessionId)).toBe(true);

    // 恢复后的会话可以继续 prompt
    second.send({
      jsonrpc: '2.0',
      id: 2,
      method: 'session/prompt',
      params: { sessionId, prompt: [{ type: 'text', text: '刚才我说了什么？' }] },
    });
    expect((await second.waitResponse(2)).result).toEqual({ stopReason: 'end_turn' });

    // 未知 id 与任意路径都返回 -32602
    second.send({
      jsonrpc: '2.0',
      id: 3,
      method: 'session/load',
      params: { sessionId: 'sess_doesnotexist', cwd },
    });
    expect((await second.waitResponse(3)).error.code).toBe(-32602);
    second.send({
      jsonrpc: '2.0',
      id: 4,
      method: 'session/load',
      params: { sessionId: '/etc/hosts', cwd },
    });
    expect((await second.waitResponse(4)).error.code).toBe(-32602);

    expect(await second.end()).toBe(0);
  });
});
