import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { McpManager, sanitizeMcpName } from '../src/mcp/manager.js';
import { FileStateTracker } from '../src/tools/file-state.js';
import type { ToolContext } from '../src/tools/types.js';
import { TodoList } from '../src/tools/types.js';

const fixture = fileURLToPath(new URL('./fixtures/mcp-echo-server.mjs', import.meta.url));

function makeCtx(): ToolContext {
  return {
    cwd: process.cwd(),
    sessionId: 'sess-mcp',
    settings: {},
    fileState: new FileStateTracker(),
    todos: new TodoList(),
  };
}

describe('MCP（stdio JSON-RPC）', () => {
  it('连接 fixture server，发现并调用工具', async () => {
    const { manager, warnings } = await McpManager.start(
      { echo: { command: process.execPath, args: [fixture] } },
      process.cwd(),
    );
    try {
      expect(warnings).toEqual([]);
      const status = manager.status();
      expect(status).toHaveLength(1);
      expect(status[0]).toMatchObject({ name: 'echo', connected: true, toolCount: 2 });

      const echo = manager.tools.find((t) => t.name === 'mcp__echo__echo');
      const fail = manager.tools.find((t) => t.name === 'mcp__echo__fail');
      expect(echo).toBeTruthy();
      expect(fail).toBeTruthy();
      expect(echo!.description).toContain('[MCP echo]');
      expect(echo!.readOnly).toBe(true); // annotations.readOnlyHint
      expect(fail!.readOnly).toBe(false);
      expect(echo!.inputSchema).toMatchObject({ type: 'object', required: ['text'] });

      expect(echo!.validate({ text: 'hi' })).toEqual({ ok: true, value: { text: 'hi' } });
      expect(echo!.validate(['not', 'object']).ok).toBe(false);

      const ctx = makeCtx();
      const res = await echo!.execute({ text: '你好' }, ctx);
      expect(res.isError).toBeFalsy();
      expect(res.content).toBe('echo: 你好');

      const failRes = await fail!.execute({}, ctx);
      expect(failRes.isError).toBe(true);
      expect(failRes.content).toBe('boom');

      // resources / prompts 桥接
      expect(status[0]).toMatchObject({ resourceCount: 2, promptCount: 1 });
      const readRes = manager.tools.find((t) => t.name === 'mcp__echo__read_resource')!;
      expect(readRes).toBeTruthy();
      expect(readRes.readOnly).toBe(true);
      expect(readRes.description).toContain('file:///notes.txt');
      expect(readRes.validate({ uri: 'file:///notes.txt' })).toEqual({ ok: true, value: { uri: 'file:///notes.txt' } });
      expect(readRes.validate({ uri: 'file:///missing' }).ok).toBe(false);
      const notes = await readRes.execute({ uri: 'file:///notes.txt' }, ctx);
      expect(notes).toMatchObject({ content: 'hello resource' });
      const bin = await readRes.execute({ uri: 'file:///bin.dat' }, ctx);
      expect(bin.content).toContain('binary resource');

      const cmds = manager.commands;
      expect(cmds).toHaveLength(1);
      const summarize = cmds[0]!;
      expect(summarize).toMatchObject({ name: 'summarize', source: 'mcp', usage: '<topic>' });
      const cmdCtx = { runtime: undefined as never, cwd: process.cwd(), settings: {}, raw: '/summarize', args: '' };
      const missing = await summarize.handler({ ...cmdCtx });
      expect(missing && 'output' in missing ? missing.output : '').toContain('缺少必要参数');
      const ok1 = await summarize.handler({ ...cmdCtx, raw: '/summarize topic=墨工', args: 'topic=墨工' });
      expect(ok1 && 'prompt' in ok1 ? ok1.prompt : '').toBe('请总结 墨工');
      const ok2 = await summarize.handler({ ...cmdCtx, raw: '/summarize 测试', args: '测试' });
      expect(ok2 && 'prompt' in ok2 ? ok2.prompt : '').toBe('请总结 测试');
    } finally {
      await manager.close();
    }
    expect(manager.status()[0]!.connected).toBe(false);
  });

  it('单个 server 启动失败只产生告警，不影响其他 server', async () => {
    const { manager, warnings } = await McpManager.start(
      {
        good: { command: process.execPath, args: [fixture] },
        bad: { command: 'definitely-not-a-real-command-mogong-test', args: [] },
        disabledOne: { command: process.execPath, args: [fixture], disabled: true },
      },
      process.cwd(),
    );
    try {
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('bad');
      const byName = Object.fromEntries(manager.status().map((s) => [s.name, s]));
      expect(byName.good!.connected).toBe(true);
      expect(byName.bad!.connected).toBe(false);
      expect(byName.bad!.error).toBeTruthy();
      expect(byName.disabledOne).toBeUndefined();
      expect(manager.tools.map((t) => t.name)).toContain('mcp__good__echo');
    } finally {
      await manager.close();
    }
  });

  it('sanitizeMcpName 处理非法字符', () => {
    expect(sanitizeMcpName('my server.v2')).toBe('my_server_v2');
    expect(sanitizeMcpName('ok-name_1')).toBe('ok-name_1');
  });
});
