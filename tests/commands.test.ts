import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentRuntime } from '../src/agent/runtime.js';
import {
  type CommandResult,
  findSlashCommand,
  listCommands,
  loadCustomCommands,
  parseSlashInput,
} from '../src/commands/registry.js';
import type { MockTurnConfig, ResolvedModelConfig, Settings } from '../src/config/settings.js';
import { textOf, userMessage } from '../src/core/messages.js';
import { MockProvider } from '../src/providers/mock.js';
import { readSessionFile, SessionStore } from '../src/session/store.js';

const clipboardMock = vi.hoisted(() => vi.fn((_text: string) => ({ method: 'osc52' as const })));
vi.mock('../src/utils/clipboard.js', () => ({ copyToClipboard: clipboardMock }));

let root: string;
let cwd: string;
let home: string;
let savedHome: string | undefined;

beforeEach(() => {
  savedHome = process.env.MOGONG_HOME;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'mogong-cmd-'));
  cwd = path.join(root, 'repo');
  home = path.join(root, 'home');
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  process.env.MOGONG_HOME = home;
});

afterEach(() => {
  if (savedHome === undefined) delete process.env.MOGONG_HOME;
  else process.env.MOGONG_HOME = savedHome;
  fs.rmSync(root, { recursive: true, force: true });
});

function makeRuntime(opts: { turns?: MockTurnConfig[]; settings?: Settings } = {}): AgentRuntime {
  const settings: Settings = opts.settings ?? {};
  const resolved: ResolvedModelConfig = {
    providerName: 'mock',
    profile: { type: 'mock', model: 'mock' },
    model: 'mock',
    contextWindow: 128000,
    maxTokens: 4096,
  };
  const provider = new MockProvider({ turns: opts.turns ?? [{ text: 'ok' }] });
  return new AgentRuntime({ cwd, settings, resolved, provider, approver: async () => ({ approved: true }) });
}

async function drain(runtime: AgentRuntime, prompt: string): Promise<void> {
  for await (const _ of runtime.send(prompt)) {
    void _;
  }
}

async function runCommand(runtime: AgentRuntime, raw: string): Promise<CommandResult | undefined> {
  const matched = findSlashCommand(raw, cwd);
  if (!matched) throw new Error(`not a command: ${raw}`);
  return matched.command.handler({
    runtime,
    cwd,
    settings: runtime.settings,
    raw,
    args: matched.args,
  });
}

describe('slash 输入解析与命令列表', () => {
  it('parseSlashInput 解析命令名与参数', () => {
    expect(parseSlashInput('/help')).toEqual({ name: 'help', args: '' });
    expect(parseSlashInput('/model deepseek/deepseek-reasoner')).toEqual({
      name: 'model',
      args: 'deepseek/deepseek-reasoner',
    });
    expect(parseSlashInput('/compact 重点保留文件名')).toEqual({ name: 'compact', args: '重点保留文件名' });
    expect(parseSlashInput('hello world')).toBeNull();
    expect(parseSlashInput(' /review   a b ')).toEqual({ name: 'review', args: 'a b' });
  });

  it('内建 11 个命令齐备；未注册的 / 路径按普通提示处理', () => {
    const names = listCommands(cwd).map((c) => c.name);
    expect(names).toEqual([
      'help',
      'clear',
      'compact',
      'model',
      'sessions',
      'resume',
      'permissions',
      'cost',
      'copy',
      'remember',
      'rewind',
      'init',
      'exit',
    ]);
    expect(findSlashCommand('/not-a-command', cwd)).toBeNull();
    expect(findSlashCommand('/etc/hosts', cwd)).toBeNull();
    expect(findSlashCommand('普通文本', cwd)).toBeNull();
    expect(findSlashCommand('/model kimi', cwd)?.args).toBe('kimi');
  });

  it('自定义命令：frontmatter 描述、$ARGUMENTS 展开、项目优先于用户', () => {
    // 用户级命令
    fs.mkdirSync(path.join(home, 'commands'), { recursive: true });
    fs.writeFileSync(path.join(home, 'commands/notes.md'), '用户版笔记：$ARGUMENTS');
    fs.writeFileSync(path.join(home, 'commands/review.md'), '用户版 review');
    // 项目级命令（同名 notes 应覆盖用户级）
    fs.mkdirSync(path.join(cwd, '.mogong/commands'), { recursive: true });
    fs.writeFileSync(
      path.join(cwd, '.mogong/commands/review.md'),
      [
        '---',
        'description: 审查暂存区改动',
        'argument-hint: "[focus]"',
        '---',
        '请审查暂存区改动。补充：$ARGUMENTS',
      ].join('\n'),
    );
    fs.writeFileSync(path.join(cwd, '.mogong/commands/notes.md'), '项目版笔记：$ARGUMENTS');
    // 无 frontmatter、无参数占位
    fs.writeFileSync(path.join(cwd, '.mogong/commands/plain.md'), '只有正文，没有参数占位。');

    const cmds = loadCustomCommands(cwd);
    const review = cmds.find((c) => c.name === 'review')!;
    expect(review.description).toBe('审查暂存区改动');
    expect(review.source).toBe('project');
    expect(review.usage).toBe('[focus]');
    const notes = cmds.find((c) => c.name === 'notes')!;
    expect(notes.source).toBe('project');
    const plain = cmds.find((c) => c.name === 'plain')!;
    expect(plain.description).toContain('自定义命令');
    expect(plain.usage).toBeUndefined();

    const listed = listCommands(cwd).map((c) => c.name);
    expect(listed).toContain('review');
    expect(listed).toContain('notes');

    const matched = findSlashCommand('/review 安全性', cwd)!;
    expect(matched.args).toBe('安全性');
    const result = matched.command.handler({
      runtime: makeRuntime(),
      cwd,
      settings: {},
      raw: '/review 安全性',
      args: '安全性',
    }) as CommandResult;
    expect(result.prompt).toBe('请审查暂存区改动。补充：安全性');

    const notesMatched = findSlashCommand('/notes 内容', cwd)!;
    const notesResult = notesMatched.command.handler({
      runtime: makeRuntime(),
      cwd,
      settings: {},
      raw: '/notes 内容',
      args: '内容',
    }) as CommandResult;
    expect(notesResult.prompt).toBe('项目版笔记：内容');
  });
});

describe('内建命令 handler', () => {
  it('/help 列出内建与自定义命令', () => {
    fs.mkdirSync(path.join(cwd, '.mogong/commands'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.mogong/commands/review.md'), '---\ndescription: 审查改动\n---\n正文');
    const out = runCommandSync(makeRuntime(), '/help');
    expect(out?.output).toContain('/compact');
    expect(out?.output).toContain('/model');
    expect(out?.output).toContain('/review');
    expect(out?.output).toContain('审查改动');
  });

  it('/init 返回生成 MOGONG.md 的提示词；/exit 返回 exit', () => {
    const runtime = makeRuntime();
    const init = runCommandSync(runtime, '/init');
    expect(init?.prompt).toContain('MOGONG.md');
    expect(runCommandSync(runtime, '/exit')?.action).toBe('exit');
  });

  it('/permissions 展示模式与规则', () => {
    const runtime = makeRuntime({ settings: { permissions: { allow: ['Bash(git status:*)'] } } });
    const out = runCommandSync(runtime, '/permissions');
    expect(out?.output).toContain('权限模式：default');
    expect(out?.output).toContain('[allow] Bash(git status:*)');
    expect(out?.output).toContain('settings');
  });

  it('/cost 显示用量（未知模型只显示 token）与上下文占用', async () => {
    const runtime = makeRuntime({ turns: [{ text: 'hi' }] });
    await drain(runtime, '你好');
    const out = runCommandSync(runtime, '/cost');
    expect(out?.output).toContain('累计用量');
    expect(out?.output).toContain('输入 100 tokens');
    expect(out?.output).toContain('未收录单价');
    expect(out?.output).toContain('上下文占用');
  });

  it('/cost 按模型币种格式费用，并显示缓存命中率', async () => {
    const runtime = makeRuntime({ turns: [{ text: 'hi' }] });
    runtime.model = 'deepseek-flash';
    runtime.usage.inputTokens = 1_000_000;
    runtime.usage.outputTokens = 0;
    runtime.usage.cacheReadTokens = 500_000;
    const out = runCommandSync(runtime, '/cost');
    // 0.5M * ¥1 + 0.5M * ¥0.02 = ¥0.51
    expect(out?.output).toContain('¥0.51');
    expect(out?.output).not.toContain('$');
    expect(out?.output).toContain('缓存命中 500000（50.0%）');
  });

  it('/clear 重置历史并开启新会话', async () => {
    const runtime = makeRuntime({ turns: [{ text: 'hi' }] });
    await drain(runtime, '你好');
    const oldSession = runtime.sessionId;
    expect(runtime.history).toHaveLength(2);
    const out = runCommandSync(runtime, '/clear');
    expect(out?.action).toBe('clear');
    expect(out?.output).toContain('已清空对话');
    expect(runtime.history).toHaveLength(0);
    expect(runtime.sessionId).not.toBe(oldSession);
  });

  it('/sessions 与 /resume 列出并恢复历史会话', async () => {
    const emptyRuntime = makeRuntime();
    fs.rmSync(emptyRuntime.sessionFile, { force: true }); // 去掉构造时创建的空会话文件
    const empty = runCommandSync(emptyRuntime, '/sessions');
    expect(empty?.output).toContain('还没有历史会话');

    const runtime = makeRuntime({ turns: [{ text: '回答一' }] });
    await drain(runtime, '旧问题一');
    const oldId = runtime.sessionId;

    // 另建一个会话文件
    const other = SessionStore.create(cwd, 'mock', 'mock');
    other.appendMessage(userMessage('另一个会话的问题'));

    const list = runCommandSync(runtime, '/sessions');
    expect(list?.output).toContain(oldId);
    expect(list?.output).toContain('旧问题一');
    expect(list?.output).toContain('另一个会话的问题');

    const resumed = runCommandSync(runtime, `/resume ${other.sessionId.slice(0, -1)}`);
    expect(resumed?.action).toBe('clear');
    expect(resumed?.output).toContain('已恢复会话');
    expect(runtime.sessionId).toBe(other.sessionId);
    expect(runtime.history).toHaveLength(1);
    expect(textOf(runtime.history[0]!)).toBe('另一个会话的问题');

    const missing = runCommandSync(runtime, '/resume no-such-id');
    expect(missing?.output).toContain('找不到会话');
    const usage = runCommandSync(runtime, '/resume');
    expect(usage?.output).toContain('用法');
  });

  it('/model 查看、同 provider 切换与跨 provider 切换', () => {
    const settings: Settings = { providers: { deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY' } } };
    const runtime = makeRuntime({ settings });

    const show = runCommandSync(runtime, '/model');
    expect(show?.output).toContain('当前模型：mock/mock');

    const same = runCommandSync(runtime, '/model mock-2');
    expect(same?.output).toContain('已切换到 mock/mock-2');
    expect(runtime.providerName).toBe('mock');
    expect(runtime.model).toBe('mock-2');

    const cross = runCommandSync(runtime, '/model deepseek/deepseek-reasoner');
    expect(cross?.output).toContain('已切换到 deepseek/deepseek-reasoner');
    expect(runtime.providerName).toBe('deepseek');
    expect(runtime.model).toBe('deepseek-reasoner');
    expect(runtime.contextWindow).toBe(128000);
  });

  it('/model default 恢复该 provider 的默认模型', () => {
    const saved = process.env.MOGONG_MODEL;
    delete process.env.MOGONG_MODEL;
    try {
      const settings: Settings = { providers: { deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY' } } };
      const runtime = makeRuntime({ settings });
      const cross = runCommandSync(runtime, '/model deepseek/deepseek-v4-pro');
      expect(cross?.output).toContain('deepseek/deepseek-v4-pro');
      expect(runtime.modelAlias).toBeUndefined();
      const back = runCommandSync(runtime, '/model default');
      expect(back?.output).toContain('已切换到 deepseek/default (deepseek-flash)');
      expect(runtime.providerName).toBe('deepseek');
      expect(runtime.model).toBe('deepseek-flash');
      expect(runtime.modelAlias).toBe('default');
      const show = runCommandSync(runtime, '/model');
      expect(show?.output).toContain('当前模型：deepseek/default (deepseek-flash)');
    } finally {
      if (saved === undefined) delete process.env.MOGONG_MODEL;
      else process.env.MOGONG_MODEL = saved;
    }
  });

  it('/copy 复制最后一条助手回复（可指定倒数第 n 条）', async () => {
    clipboardMock.mockClear();
    const runtime = makeRuntime({ turns: [{ text: 'first reply' }, { text: 'second reply' }] });
    const empty = runCommandSync(runtime, '/copy');
    expect(empty?.output).toContain('没有可复制的助手回复');
    expect(clipboardMock).not.toHaveBeenCalled();

    await drain(runtime, 'q1');
    await drain(runtime, 'q2');
    const one = runCommandSync(runtime, '/copy');
    expect(one?.output).toContain('已复制');
    expect(clipboardMock).toHaveBeenLastCalledWith('second reply');
    const two = runCommandSync(runtime, '/copy 2');
    expect(two?.output).toContain('已复制');
    expect(clipboardMock).toHaveBeenLastCalledWith('first reply');
    const bad = runCommandSync(runtime, '/copy 9');
    expect(bad?.output).toContain('没有倒数第 9 条');
    const usage = runCommandSync(runtime, '/copy x');
    expect(usage?.output).toContain('用法');
  });

  it('/compact：太短时提示；有历史时压缩并落盘 compact 条目', async () => {
    const runtime = makeRuntime({ turns: [{ text: '这是摘要内容' }] });
    const short = await runCommand(runtime, '/compact');
    expect(short?.output).toContain('太短');

    runtime.history.push(userMessage('第一条'), userMessage('第二条'), userMessage('第三条'), userMessage('第四条'));
    const out = await runCommand(runtime, '/compact 重点保留结论');
    expect(out?.output).toContain('已压缩历史');
    expect(textOf(runtime.history[0]!)).toContain('<summary>');
    expect(textOf(runtime.history[0]!)).toContain('这是摘要内容');

    const state = readSessionFile(runtime.sessionFile);
    expect(textOf(state.messages[0]!)).toContain('这是摘要内容');
    expect(runtime.usage.inputTokens).toBeGreaterThan(0);
  });

  it('/remember 写入项目跨会话记忆并进入后续系统提示', () => {
    const runtime = makeRuntime();
    const out = runCommandSync(runtime, '/remember 这个项目统一用 pnpm 管理依赖');
    expect(out?.output).toContain('已记入项目记忆');
    expect(out?.output).toContain('pnpm');

    const fresh = makeRuntime();
    expect(fresh.systemPrompt).toContain('这个项目统一用 pnpm 管理依赖');
    expect(fresh.systemPrompt).toContain('MEMORY.md');

    const usage = runCommandSync(runtime, '/remember');
    expect(usage?.output).toContain('用法');
  });

  it('/rewind 回退到上一条用户消息之前，并落盘 rewind 条目', async () => {
    const runtime = makeRuntime({ turns: [{ text: '回答一' }, { text: '回答二' }] });
    await drain(runtime, '问题一');
    await drain(runtime, '问题二');
    expect(runtime.history).toHaveLength(4);

    const out = runCommandSync(runtime, '/rewind');
    expect(out?.output).toContain('已回退 2 条消息（剩余 2 条）');
    expect(runtime.history).toHaveLength(2);
    expect(textOf(runtime.history[0]!)).toBe('问题一');

    // 落盘后重放保持一致
    const state = readSessionFile(runtime.sessionFile);
    expect(state.messages).toHaveLength(2);
    expect(textOf(state.messages[0]!)).toBe('问题一');

    // 回退超过剩余条数时退到开头，再回退则没有可回退的
    const all = runCommandSync(runtime, '/rewind 5');
    expect(all?.output).toContain('已回退 2 条消息（剩余 0 条）');
    expect(runtime.history).toHaveLength(0);
    const none = runCommandSync(runtime, '/rewind');
    expect(none?.output).toContain('没有可回退');
    const bad = runCommandSync(runtime, '/rewind abc');
    expect(bad?.output).toContain('用法');
  });
});

/** 同步 handler 的便捷包装（所有非 async 的内建命令） */
function runCommandSync(runtime: AgentRuntime, raw: string): CommandResult | undefined {
  const matched = findSlashCommand(raw, cwd);
  if (!matched) throw new Error(`not a command: ${raw}`);
  const result = matched.command.handler({
    runtime,
    cwd,
    settings: runtime.settings,
    raw,
    args: matched.args,
  });
  if (result instanceof Promise) throw new Error(`command ${matched.command.name} is async`);
  return result;
}
