import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { BashTool } from '../src/tools/bash.js';
import { EditTool } from '../src/tools/edit.js';
import { FileStateTracker } from '../src/tools/file-state.js';
import { GlobTool } from '../src/tools/glob.js';
import { GrepTool } from '../src/tools/grep.js';
import { builtinTools } from '../src/tools/index.js';
import { globToRegExp, isWithinDir, matchPathGlob, resolveInputPath } from '../src/tools/paths.js';
import { ReadTool } from '../src/tools/read.js';
import { TaskTool } from '../src/tools/task.js';
import { TodoWriteTool } from '../src/tools/todo.js';
import { defineTool, TodoList, type ToolContext, ToolRegistry } from '../src/tools/types.js';
import { htmlToText, WebFetchTool } from '../src/tools/webfetch.js';
import { WriteTool } from '../src/tools/write.js';
import { diffLines, formatDiff } from '../src/utils/diff.js';

let cwd: string;

beforeEach(() => {
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mogong-tools-'));
});

afterEach(() => {
  fs.rmSync(cwd, { recursive: true, force: true });
});

function ctx(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    cwd,
    sessionId: 'sess-test',
    settings: {},
    fileState: new FileStateTracker(),
    todos: new TodoList(),
    ...overrides,
  };
}

describe('defineTool 与 ToolRegistry', () => {
  it('zod 生成 JSON Schema（无 $schema）且校验失败给出可读错误', () => {
    const tool = defineTool({
      name: 'TestTool',
      description: 'd',
      schema: z.object({ count: z.number().int(), name: z.string().optional() }),
      readOnly: true,
      async execute(input) {
        return { content: `count=${input.count}` };
      },
    });
    expect(tool.inputSchema.$schema).toBeUndefined();
    expect(tool.inputSchema.type).toBe('object');
    expect(tool.inputSchema.required).toEqual(['count']);
    expect(tool.readOnly).toBe(true);
    expect(tool.concurrencySafe).toBe(true);
    expect(tool.validate({ count: 3 })).toEqual({ ok: true, value: { count: 3 } });
    const bad = tool.validate({ count: 'x' });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toContain('InputValidationError');

    const registry = new ToolRegistry([...builtinTools, tool]);
    expect(registry.names()).toContain('Read');
    expect(registry.get('TestTool')!.name).toBe('TestTool');
    expect(registry.without(['Bash']).get('Bash')).toBeUndefined();
    expect(registry.only(['Read', 'Grep']).names().sort()).toEqual(['Grep', 'Read']);
    expect(registry.specs().find((s) => s.name === 'TestTool')!.inputSchema.required).toEqual(['count']);
  });

  it('路径工具：globToRegExp、matchPathGlob、isWithinDir', () => {
    expect(globToRegExp('src/**/*.ts').test('src/a/b/c.ts')).toBe(true);
    expect(globToRegExp('src/**/*.ts').test('src/c.ts')).toBe(true);
    expect(globToRegExp('a/**/b').test('a/b')).toBe(true);
    expect(globToRegExp('a/**/b').test('a/x/y/b')).toBe(true);
    expect(globToRegExp('*.{ts,js}').test('foo.js')).toBe(true);
    expect(globToRegExp('*.{ts,js}').test('foo.py')).toBe(false);
    expect(matchPathGlob('*.md', 'docs/readme.md')).toBe(true);
    expect(matchPathGlob('src/**', 'src/a/b.ts')).toBe(true);
    expect(matchPathGlob('src/**', 'lib/a.ts')).toBe(false);
    const base = path.join(os.tmpdir(), 'within', 'b');
    expect(isWithinDir(base, path.join(base, 'c'))).toBe(true);
    expect(isWithinDir(base, `${base}c`)).toBe(false);
    expect(isWithinDir(base, path.dirname(base))).toBe(false);
    const workdir = path.join(os.tmpdir(), 'w');
    expect(resolveInputPath('x.txt', workdir)).toBe(path.join(workdir, 'x.txt'));
  });
});

describe('Read / Write / Edit', () => {
  it('Write 创建目录与文件，Read 带行号读取', async () => {
    const c = ctx();
    const w = await WriteTool.execute({ file_path: 'sub/dir/a.txt', content: 'line1\nline2\nline3\n' }, c);
    expect(w.isError).toBeFalsy();
    expect(w.content).toContain('已创建');
    expect(fs.readFileSync(path.join(cwd, 'sub/dir/a.txt'), 'utf8')).toBe('line1\nline2\nline3\n');

    const r = await ReadTool.execute({ file_path: 'sub/dir/a.txt' }, c);
    expect(r.isError).toBeFalsy();
    const lines = r.content.split('\n');
    expect(lines[0]).toMatch(/^\s+1\tline1$/);
    expect(lines[2]).toMatch(/^\s+3\tline3$/);

    const r2 = await ReadTool.execute({ file_path: 'sub/dir/a.txt', offset: 2, limit: 1 }, c);
    expect(r2.content).toContain('line2');
    expect(r2.content).not.toContain('line1');
    expect(r2.content).toContain('共 3 行');

    const w2 = await WriteTool.execute({ file_path: 'sub/dir/a.txt', content: 'new' }, c);
    expect(w2.content).toContain('已覆盖');
  });

  it('Read 错误：不存在、目录、二进制、超长行、offset 越界', async () => {
    const c = ctx();
    expect((await ReadTool.execute({ file_path: 'missing.txt' }, c)).isError).toBe(true);
    fs.mkdirSync(path.join(cwd, 'adir'));
    expect((await ReadTool.execute({ file_path: 'adir' }, c)).content).toContain('是目录');
    fs.writeFileSync(path.join(cwd, 'bin.dat'), Buffer.from([1, 2, 0, 3]));
    expect((await ReadTool.execute({ file_path: 'bin.dat' }, c)).content).toContain('二进制');
    fs.writeFileSync(path.join(cwd, 'long.txt'), `${'a'.repeat(2500)}\n`);
    const long = await ReadTool.execute({ file_path: 'long.txt' }, c);
    expect(long.content).toContain('该行过长');
    fs.writeFileSync(path.join(cwd, 'one.txt'), 'only\n');
    expect((await ReadTool.execute({ file_path: 'one.txt', offset: 5 }, c)).isError).toBe(true);
  });

  it('Edit 要求先 Read、校验唯一性、检测外部改动、支持 replace_all', async () => {
    const c = ctx();
    fs.writeFileSync(path.join(cwd, 'e.txt'), 'foo bar foo\n');
    // 未读先改
    const e0 = await EditTool.execute({ file_path: 'e.txt', old_string: 'foo', new_string: 'baz' }, c);
    expect(e0.isError).toBe(true);
    expect(e0.content).toContain('Read');

    await ReadTool.execute({ file_path: 'e.txt' }, c);
    // 多处匹配未指定 replace_all
    const e1 = await EditTool.execute({ file_path: 'e.txt', old_string: 'foo', new_string: 'baz' }, c);
    expect(e1.isError).toBe(true);
    expect(e1.content).toContain('2 处');

    // 唯一替换
    const e2 = await EditTool.execute({ file_path: 'e.txt', old_string: 'bar', new_string: 'qux' }, c);
    expect(e2.isError).toBeFalsy();
    expect(e2.content).toContain('已编辑');
    expect(e2.content).toContain('+ qux');
    expect(fs.readFileSync(path.join(cwd, 'e.txt'), 'utf8')).toBe('foo qux foo\n');

    // 替换全部（写入后 fileState 已更新，可继续编辑）
    const e3 = await EditTool.execute({ file_path: 'e.txt', old_string: 'foo', new_string: 'z', replace_all: true }, c);
    expect(e3.isError).toBeFalsy();
    expect(fs.readFileSync(path.join(cwd, 'e.txt'), 'utf8')).toBe('z qux z\n');

    // 找不到
    const e4 = await EditTool.execute({ file_path: 'e.txt', old_string: 'nope', new_string: 'x' }, c);
    expect(e4.isError).toBe(true);
    expect(e4.content).toContain('找不到');

    // 相同替换
    const e5 = await EditTool.execute({ file_path: 'e.txt', old_string: 'z', new_string: 'z' }, c);
    expect(e5.isError).toBe(true);

    // 外部修改后的陈旧读取检测
    fs.writeFileSync(path.join(cwd, 'e.txt'), 'completely different content here\n');
    const e6 = await EditTool.execute({ file_path: 'e.txt', old_string: 'completely', new_string: 'totally' }, c);
    expect(e6.isError).toBe(true);
    expect(e6.content).toContain('重新读取');
  });
});

describe.skipIf(process.platform === 'win32')('Bash', () => {
  it('执行命令并返回退出码与输出', async () => {
    const ok = await BashTool.execute({ command: 'echo hello && pwd' }, ctx());
    expect(ok.isError).toBeFalsy();
    expect(ok.content).toContain('Exit code: 0');
    expect(ok.content).toContain('hello');
    expect(ok.content).toContain(cwd);

    const fail = await BashTool.execute({ command: 'echo out; echo err >&2; exit 3' }, ctx());
    expect(fail.isError).toBe(true);
    expect(fail.content).toContain('Exit code: 3');
    expect(fail.content).toContain('out');
    expect(fail.content).toContain('err');
  });

  it('超时终止并标记错误', async () => {
    const t0 = Date.now();
    const res = await BashTool.execute({ command: 'sleep 5', timeout: 1000 }, ctx());
    expect(res.isError).toBe(true);
    expect(res.content).toContain('超时');
    expect(Date.now() - t0).toBeLessThan(4000);
  });

  it('abort 终止命令', async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 150);
    const res = await BashTool.execute({ command: 'sleep 5' }, ctx({ signal: controller.signal }));
    expect(res.isError).toBe(true);
    expect(res.content).toContain('中断');
  });

  it('长输出被截断（首尾保留）', async () => {
    const res = await BashTool.execute(
      { command: `node -e "process.stdout.write('A'.repeat(20000) + 'M'.repeat(20000) + 'Z'.repeat(20000))"` },
      ctx(),
    );
    expect(res.isError).toBeFalsy();
    expect(res.content).toContain('省略中间');
    expect(res.content).toContain('AAAAAAAAAA');
    expect(res.content).toContain('ZZZZZZZZZZ');
  });
});

describe('Glob / Grep', () => {
  function setupTree(): void {
    fs.mkdirSync(path.join(cwd, 'src/lib'), { recursive: true });
    fs.mkdirSync(path.join(cwd, 'node_modules/pkg'), { recursive: true });
    fs.writeFileSync(path.join(cwd, 'README.md'), '# hello\nworld\n');
    fs.writeFileSync(path.join(cwd, 'src/index.ts'), 'export const Foo = 1;\nimport x from "./lib/util";\n');
    fs.writeFileSync(path.join(cwd, 'src/lib/util.ts'), 'export function helper() {\n  return "FOO bar";\n}\n');
    fs.writeFileSync(path.join(cwd, 'src/lib/util.test.ts'), 'test("foo", () => {});\n');
    fs.writeFileSync(path.join(cwd, 'node_modules/pkg/index.ts'), 'export const FOO = 2;\n');
  }

  it('Glob 匹配、跳过 node_modules、无匹配提示', async () => {
    setupTree();
    const r = await GlobTool.execute({ pattern: '**/*.ts' }, ctx());
    expect(r.content).toContain('src/index.ts');
    expect(r.content).toContain('src/lib/util.ts');
    expect(r.content).not.toContain('node_modules');
    const r2 = await GlobTool.execute({ pattern: '*.md' }, ctx());
    expect(r2.content).toBe('README.md');
    const r3 = await GlobTool.execute({ pattern: '**/*.py' }, ctx());
    expect(r3.content).toContain('未找到');
    const r4 = await GlobTool.execute({ pattern: '**/*.ts', path: 'src/lib' }, ctx());
    expect(r4.content).toContain('util.ts');
    expect(r4.content).not.toContain('src/index.ts');
  });

  it('Grep 三种输出模式、glob 过滤、忽略大小写、非法正则', async () => {
    setupTree();
    const files = await GrepTool.execute({ pattern: 'foo', ignore_case: true }, ctx());
    expect(files.content).toContain('src/index.ts');
    expect(files.content).toContain('src/lib/util.ts');
    expect(files.content).toContain('src/lib/util.test.ts');
    expect(files.content).not.toContain('node_modules');

    const sensitive = await GrepTool.execute({ pattern: 'FOO' }, ctx());
    expect(sensitive.content).toContain('src/lib/util.ts');
    expect(sensitive.content).not.toContain('src/index.ts');

    const content = await GrepTool.execute({ pattern: 'helper', output_mode: 'content' }, ctx());
    expect(content.content).toContain('src/lib/util.ts:1:');
    expect(content.content).toContain('export function helper');

    const count = await GrepTool.execute(
      { pattern: 'foo', output_mode: 'count', ignore_case: true, glob: '*.ts' },
      ctx(),
    );
    expect(count.content).toContain('src/index.ts:1');
    expect(count.content).toContain('src/lib/util.ts:1');
    expect(count.content).toContain('src/lib/util.test.ts:1');

    const bad = await GrepTool.execute({ pattern: '(' }, ctx());
    expect(bad.isError).toBe(true);
    const none = await GrepTool.execute({ pattern: 'nothing_here_xyz' }, ctx());
    expect(none.content).toContain('未找到');
  });
});

describe('TodoWrite / Task / WebFetch', () => {
  it('TodoWrite 更新待办列表', async () => {
    const c = ctx();
    const res = await TodoWriteTool.execute(
      {
        todos: [
          { content: '第一步', status: 'completed' },
          { content: '第二步', status: 'in_progress', activeForm: '正在做第二步' },
          { content: '第三步', status: 'pending' },
        ],
      },
      c,
    );
    expect(res.isError).toBeFalsy();
    expect(res.content).toContain('☑ 第一步');
    expect(res.content).toContain('◐ 第二步');
    expect(res.content).toContain('正在做第二步');
    expect(c.todos.get()).toHaveLength(3);
  });

  it('Task 无 spawnSubagent 时报错，有则转发', async () => {
    const noSpawn = await TaskTool.execute({ description: '探索', prompt: '找东西' }, ctx());
    expect(noSpawn.isError).toBe(true);
    let captured: unknown = null;
    const withSpawn = await TaskTool.execute(
      { description: '探索', prompt: '找东西', subagent_type: 'explore' },
      ctx({
        spawnSubagent: async (req) => {
          captured = req;
          return { content: '报告内容' };
        },
      }),
    );
    expect(withSpawn.content).toBe('报告内容');
    expect(captured).toEqual({ description: '探索', prompt: '找东西', subagentType: 'explore' });
  });

  it('htmlToText 去除标签与脚本', () => {
    const text = htmlToText(
      '<html><head><title>T</title><style>x{}</style></head><body><h1>标题</h1><script>alert(1)</script><p>Hello&nbsp;&amp; <b>world</b></p><!-- c --></body></html>',
    );
    expect(text).toContain('标题');
    expect(text).toContain('Hello & world');
    expect(text).not.toContain('alert');
    expect(text).not.toContain('x{}');
  });

  it('WebFetch 使用 fetchFn 抓取并转换 HTML', async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response('<html><body><p>页面内容 &lt;ok&gt;</p></body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    const res = await WebFetchTool.execute({ url: 'https://example.com/page' }, ctx({ fetchFn: fakeFetch }));
    expect(res.isError).toBeFalsy();
    expect(res.content).toContain('页面内容 <ok>');

    const bad = await WebFetchTool.execute({ url: 'file:///etc/passwd' }, ctx({ fetchFn: fakeFetch }));
    expect(bad.isError).toBe(true);

    const errFetch: typeof fetch = async () => new Response('nope', { status: 404, statusText: 'Not Found' });
    const res2 = await WebFetchTool.execute({ url: 'https://example.com/404' }, ctx({ fetchFn: errFetch }));
    expect(res2.isError).toBe(true);
    expect(res2.content).toContain('404');
  });
});

describe('diff 工具', () => {
  it('行级 diff 与格式化预览', () => {
    const lines = diffLines('a\nb\nc', 'a\nB\nc');
    expect(lines.map((l) => l.op)).toEqual(['equal', 'del', 'add', 'equal']);
    const text = formatDiff('line1\nline2', 'line1\nline2 changed', 40);
    expect(text).toContain('- line2');
    expect(text).toContain('+ line2 changed');
    expect(formatDiff('same', 'same')).toBe('(无变化)');
  });
});
