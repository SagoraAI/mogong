import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildSystemPrompt, loadMemoryFiles, loadSkillsIndex } from '../src/agent/context.js';
import { appendProjectMemory, loadProjectMemory, projectMemoryPath } from '../src/agent/memory.js';
import { AgentRuntime } from '../src/agent/runtime.js';
import { findSlashCommand, listCommands } from '../src/commands/registry.js';
import type { ResolvedModelConfig, Settings } from '../src/config/settings.js';
import { applyPluginSettings, loadPlugins, pluginContributionDirs } from '../src/plugins/registry.js';
import { MockProvider } from '../src/providers/mock.js';

let root: string;
let cwd: string;
let home: string;
let savedHome: string | undefined;

beforeEach(() => {
  savedHome = process.env.MOGONG_HOME;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'mogong-plug-'));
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

function writeFile(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function makeRuntime(): AgentRuntime {
  const settings: Settings = {};
  const resolved: ResolvedModelConfig = {
    providerName: 'mock',
    profile: { type: 'mock', model: 'mock' },
    model: 'mock',
    contextWindow: 128000,
    maxTokens: 4096,
  };
  return new AgentRuntime({ cwd, settings, resolved, provider: new MockProvider({ turns: [{ text: 'ok' }] }) });
}

describe('Skills 索引', () => {
  it('加载项目 / 用户 / 插件技能，frontmatter 解析与同名覆盖', () => {
    writeFile(
      path.join(cwd, '.mogong/skills/pdf/SKILL.md'),
      '---\nname: pdf-tools\ndescription: Handle PDF files\n---\n# Steps\nRead this then do X.',
    );
    writeFile(path.join(home, 'skills/notes/SKILL.md'), '---\ndescription: Take notes\n---\nbody');
    // 同名技能：项目覆盖用户
    writeFile(path.join(home, 'skills/pdf/SKILL.md'), '---\ndescription: user pdf\n---\nbody');

    const skills = loadSkillsIndex(cwd);
    const byName = Object.fromEntries(skills.map((s) => [s.name, s]));
    expect(byName['pdf-tools']).toMatchObject({ description: 'Handle PDF files', source: 'project' });
    expect(byName['pdf-tools']!.path).toContain(path.join('.mogong', 'skills', 'pdf', 'SKILL.md'));
    expect(byName.notes).toMatchObject({ description: 'Take notes', source: 'user' });

    const prompt = buildSystemPrompt({ cwd, model: 'm', provider: 'p', skills });
    expect(prompt).toContain('# Skills');
    expect(prompt).toContain('pdf-tools — Handle PDF files');
  });

  it('运行时系统提示包含 Skills 索引', () => {
    writeFile(path.join(cwd, '.mogong/skills/alpha/SKILL.md'), '---\ndescription: Alpha skill\n---\nbody');
    const runtime = makeRuntime();
    expect(runtime.systemPrompt).toContain('alpha — Alpha skill');
    expect(runtime.systemPrompt).toContain('SKILL.md');
  });
});

describe('跨会话持久记忆', () => {
  it('appendProjectMemory 写入项目 MEMORY.md，并进入 loadMemoryFiles / 系统提示', () => {
    appendProjectMemory(cwd, '统一使用 pnpm');
    appendProjectMemory(cwd, '测试命令是 npm test');
    const file = projectMemoryPath(cwd);
    expect(file).toBe(path.join(home, 'projects', path.basename(path.dirname(file)), 'MEMORY.md'));
    expect(loadProjectMemory(cwd)).toContain('统一使用 pnpm');
    expect(loadProjectMemory(cwd)).toContain('测试命令是 npm test');

    const memories = loadMemoryFiles(cwd, home);
    expect(memories.some((m) => m.path === file && m.content.includes('统一使用 pnpm'))).toBe(true);

    const runtime = makeRuntime();
    expect(runtime.systemPrompt).toContain('统一使用 pnpm');
  });
});

describe('插件体系', () => {
  function setupPlugin(): void {
    const dir = path.join(cwd, '.mogong/plugins/hello');
    writeFile(
      path.join(dir, 'plugin.json'),
      JSON.stringify({
        name: 'hello-plugin',
        version: '0.1.0',
        commands: 'commands',
        skills: 'skills',
        hooks: {
          PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'echo plugin-hook' }] }],
        },
        mcpServers: { svc: { command: 'node', args: ['srv.js'] } },
      }),
    );
    writeFile(path.join(dir, 'commands/greet.md'), '---\ndescription: Greet someone\n---\nSay hi to $ARGUMENTS');
    writeFile(path.join(dir, 'skills/code-review/SKILL.md'), '---\ndescription: Review code\n---\nBody');
    // 禁用的插件与损坏的清单应被忽略
    writeFile(path.join(cwd, '.mogong/plugins/off/plugin.json'), JSON.stringify({ name: 'off', enabled: false }));
    writeFile(path.join(cwd, '.mogong/plugins/broken/plugin.json'), '{ not json');
  }

  it('loadPlugins 读取清单并忽略禁用 / 损坏插件', () => {
    setupPlugin();
    const plugins = loadPlugins(cwd);
    expect(plugins.map((p) => p.name)).toEqual(['hello-plugin']);
    expect(plugins[0]).toMatchObject({ source: 'project' });
    expect(pluginContributionDirs(cwd, 'commands').some((d) => d.endsWith(path.join('hello', 'commands')))).toBe(true);
  });

  it('插件提供的命令 / Skills / hooks / MCP 生效', () => {
    setupPlugin();
    const names = listCommands(cwd).map((c) => c.name);
    expect(names).toContain('greet');
    const matched = findSlashCommand('/greet 世界', cwd)!;
    expect(matched.command.source).toBe('plugin');
    const result = matched.command.handler({ runtime: makeRuntime(), cwd, settings: {}, raw: '', args: '世界' }) as {
      prompt?: string;
    };
    expect(result.prompt).toBe('Say hi to 世界');

    const skills = loadSkillsIndex(cwd);
    expect(skills.find((s) => s.name === 'code-review')).toMatchObject({
      source: 'plugin',
      description: 'Review code',
    });

    // hooks / mcpServers 合并：插件在前，用户 settings 在后（用户优先）
    const merged = applyPluginSettings(
      { hooks: { PostToolUse: [{ hooks: [{ type: 'command', command: 'echo user-hook' }] }] } },
      cwd,
    );
    const post = merged.hooks?.PostToolUse ?? [];
    expect(post).toHaveLength(2);
    expect(post[0]!.hooks[0]!.command).toBe('echo plugin-hook');
    expect(post[1]!.hooks[0]!.command).toBe('echo user-hook');
    expect(merged.mcpServers?.svc).toEqual({ command: 'node', args: ['srv.js'] });
  });
});
