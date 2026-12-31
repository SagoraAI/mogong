import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseArgs } from '../src/cli-args.js';
import { canonicalProviderName, PROVIDER_PRESETS } from '../src/config/presets.js';
import {
  loadSettingsWithInfo,
  mergeProfile,
  mergeSettings,
  redactProfile,
  resolveModelConfig,
  type Settings,
} from '../src/config/settings.js';
import { ConfigError } from '../src/core/errors.js';

function tmpDir(prefix = 'mogong-test-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

let savedHome: string | undefined;
let home: string;
let cwd: string;

beforeEach(() => {
  savedHome = process.env.MOGONG_HOME;
  home = tmpDir('mogong-home-');
  cwd = tmpDir('mogong-cwd-');
  process.env.MOGONG_HOME = home;
});

afterEach(() => {
  if (savedHome === undefined) delete process.env.MOGONG_HOME;
  else process.env.MOGONG_HOME = savedHome;
});

describe('预设与合并', () => {
  it('别名解析与预设完整性', () => {
    expect(canonicalProviderName('dashscope')).toBe('qwen');
    expect(canonicalProviderName('glm')).toBe('zhipu');
    expect(canonicalProviderName('moonshot')).toBe('kimi');
    expect(canonicalProviderName('deepseek')).toBe('deepseek');
    for (const name of [
      'deepseek',
      'qwen',
      'zhipu',
      'kimi',
      'minimax',
      'siliconflow',
      'openrouter',
      'openai',
      'ollama',
      'mock',
    ]) {
      expect(PROVIDER_PRESETS[name]).toBeTruthy();
    }
    expect(Object.keys(PROVIDER_PRESETS).some((k) => k.includes('anthropic'))).toBe(false);
  });

  it('mergeProfile 合并 headers 与 extraBody', () => {
    const merged = mergeProfile(
      { baseUrl: 'https://a', headers: { 'x-a': '1' }, extraBody: { a: 1 } },
      { baseUrl: 'https://b', headers: { 'x-b': '2' }, extraBody: { b: 2 } },
    );
    expect(merged.baseUrl).toBe('https://b');
    expect(merged.headers).toEqual({ 'x-a': '1', 'x-b': '2' });
    expect(merged.extraBody).toEqual({ a: 1, b: 2 });
  });

  it('mergeSettings 数组拼接、mcp 按名覆盖、env 合并', () => {
    const base: Settings = {
      provider: 'deepseek',
      providers: { deepseek: { model: 'deepseek-chat', headers: { a: '1' } } },
      permissions: { allow: ['Read'], deny: ['Bash(rm:*)'], defaultMode: 'default' },
      hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'a' }] }] },
      mcpServers: { fs: { command: 'a' } },
      env: { A: '1' },
    };
    const next: Settings = {
      provider: 'kimi',
      providers: { deepseek: { model: 'deepseek-reasoner', headers: { b: '2' } } },
      permissions: { allow: ['Glob'], ask: ['Edit'], defaultMode: 'plan' },
      hooks: { PreToolUse: [{ matcher: 'Edit', hooks: [{ command: 'b' }] }] },
      mcpServers: { fs: { command: 'b' } },
      env: { B: '2' },
    };
    const m = mergeSettings(base, next);
    expect(m.provider).toBe('kimi');
    expect(m.providers!.deepseek).toEqual({ model: 'deepseek-reasoner', headers: { a: '1', b: '2' } });
    expect(m.permissions).toEqual({
      allow: ['Read', 'Glob'],
      deny: ['Bash(rm:*)'],
      ask: ['Edit'],
      defaultMode: 'plan',
    });
    expect(m.hooks!.PreToolUse).toHaveLength(2);
    expect(m.mcpServers!.fs.command).toBe('b');
    expect(m.env).toEqual({ A: '1', B: '2' });
  });
});

describe('loadSettings 分层加载', () => {
  it('全局 → 项目 → 本地 → .mcp.json 合并', () => {
    fs.mkdirSync(path.join(home), { recursive: true });
    fs.writeFileSync(
      path.join(home, 'settings.json'),
      JSON.stringify({ provider: 'deepseek', model: 'deepseek-chat', permissions: { allow: ['Read'] } }),
    );
    fs.mkdirSync(path.join(cwd, '.mogong'), { recursive: true });
    fs.writeFileSync(
      path.join(cwd, '.mogong', 'settings.json'),
      JSON.stringify({ model: 'deepseek-reasoner', permissions: { allow: ['Glob'] } }),
    );
    fs.writeFileSync(
      path.join(cwd, '.mogong', 'settings.local.json'),
      JSON.stringify({ permissions: { defaultMode: 'plan' } }),
    );
    fs.writeFileSync(
      path.join(cwd, '.mcp.json'),
      JSON.stringify({ mcpServers: { echo: { command: 'node', args: ['srv.js'] } } }),
    );

    const { settings, files } = loadSettingsWithInfo(cwd);
    expect(settings.provider).toBe('deepseek');
    expect(settings.model).toBe('deepseek-reasoner');
    expect(settings.permissions).toEqual({ allow: ['Read', 'Glob'], defaultMode: 'plan' });
    expect(settings.mcpServers!.echo.command).toBe('node');
    expect(files).toHaveLength(4);
  });

  it('非法 JSON 抛出 ConfigError', () => {
    fs.mkdirSync(path.join(cwd, '.mogong'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.mogong', 'settings.json'), '{ not json');
    expect(() => loadSettingsWithInfo(cwd)).toThrow(ConfigError);
  });
});

describe('resolveModelConfig', () => {
  it('显式 provider + 环境变量 Key', () => {
    const r = resolveModelConfig({}, { provider: 'deepseek' }, { DEEPSEEK_API_KEY: 'sk-x' });
    expect(r.providerName).toBe('deepseek');
    expect(r.model).toBe('deepseek-flash');
    expect(r.profile.baseUrl).toBe('https://api.deepseek.com/v1');
    expect(r.profile.type).toBe('openai-compatible');
    expect(r.contextWindow).toBe(128000);
    expect(r.maxTokens).toBe(8192);
  });

  it('环境变量自动探测 provider，并遵循模型优先级', () => {
    const env = { DEEPSEEK_API_KEY: 'k' };
    expect(resolveModelConfig({}, {}, env).providerName).toBe('deepseek');
    expect(resolveModelConfig({ model: 'deepseek-reasoner' }, {}, env).model).toBe('deepseek-reasoner');
    expect(resolveModelConfig({ model: 'settings-model' }, {}, { ...env, MOGONG_MODEL: 'env-model' }).model).toBe(
      'env-model',
    );
    expect(
      resolveModelConfig({ model: 'settings-model' }, { model: 'cli-model' }, { ...env, MOGONG_MODEL: 'env-model' })
        .model,
    ).toBe('cli-model');
  });

  it('支持 --model provider/model 拆分的规则', () => {
    const r = resolveModelConfig({}, { model: 'kimi/kimi-k2-turbo-preview' }, { MOONSHOT_API_KEY: 'k' });
    expect(r.providerName).toBe('kimi');
    expect(r.model).toBe('kimi-k2-turbo-preview');
    // openrouter 的 org/model 不应被误拆（head 不是已知 provider）
    const r2 = resolveModelConfig(
      { provider: 'openrouter' },
      { model: 'anthropic/claude-x' },
      { OPENROUTER_API_KEY: 'k' },
    );
    expect(r2.providerName).toBe('openrouter');
    expect(r2.model).toBe('anthropic/claude-x');
  });

  it('模型别名 default 表示使用默认模型，而不是字面模型名', () => {
    const env = { DEEPSEEK_API_KEY: 'k' };
    // settings.model = "default" → 回退到预设默认模型，并记录 modelAlias 供界面展示
    const fromSettings = resolveModelConfig({ model: 'default' }, {}, env);
    expect(fromSettings.model).toBe('deepseek-flash');
    expect(fromSettings.modelAlias).toBe('default');
    // 未配置别名时不设置 modelAlias
    expect(resolveModelConfig({}, {}, env).modelAlias).toBeUndefined();
    expect(resolveModelConfig({ model: 'deepseek-reasoner' }, {}, env).modelAlias).toBeUndefined();
    // --model default → 回退到 settings.model
    expect(resolveModelConfig({ model: 'deepseek-reasoner' }, { model: 'default' }, env).model).toBe(
      'deepseek-reasoner',
    );
    // MOGONG_MODEL=default → 继续回退
    expect(resolveModelConfig({ model: 'deepseek-reasoner' }, {}, { ...env, MOGONG_MODEL: 'default' }).model).toBe(
      'deepseek-reasoner',
    );
    // --model provider/default 也识别别名
    expect(resolveModelConfig({}, { model: 'deepseek/default' }, env).model).toBe('deepseek-flash');
    // providers.<name>.model = "default" → 回退到预设默认，解析结果中的 profile.model 为实际模型
    const r = resolveModelConfig({ provider: 'deepseek', providers: { deepseek: { model: 'default' } } }, {}, env);
    expect(r.model).toBe('deepseek-flash');
    expect(r.profile.model).toBe('deepseek-flash');
    expect(r.modelAlias).toBe('default');
    // 大小写不敏感
    expect(resolveModelConfig({}, { provider: 'deepseek', model: 'Default' }, env).model).toBe('deepseek-flash');
    // provider 本身没有默认模型时仍然报错
    expect(() => resolveModelConfig({}, { provider: 'openai', model: 'default' }, { OPENAI_API_KEY: 'k' })).toThrow(
      /未指定模型/,
    );
  });

  it('自定义 profile 覆盖预设字段', () => {
    const settings: Settings = {
      provider: 'deepseek',
      providers: {
        deepseek: {
          baseUrl: 'https://proxy.example.com/v1',
          apiKeyEnv: 'MY_KEY',
          contextWindow: 64000,
          maxTokens: 4096,
        },
      },
    };
    const r = resolveModelConfig(settings, {}, { MY_KEY: 'k' });
    expect(r.profile.baseUrl).toBe('https://proxy.example.com/v1');
    expect(r.profile.apiKeyEnv).toBe('MY_KEY');
    expect(r.contextWindow).toBe(64000);
    expect(r.maxTokens).toBe(4096);
  });

  it('自定义 provider（无预设）+ 别名 profile 也生效', () => {
    const settings: Settings = {
      provider: 'my-gateway',
      providers: { 'my-gateway': { baseUrl: 'https://llm.example.com/v1', model: 'my-model', apiKeyEnv: 'GW_KEY' } },
    };
    const r = resolveModelConfig(settings, {}, { GW_KEY: 'k' });
    expect(r.providerName).toBe('my-gateway');
    expect(r.model).toBe('my-model');
    expect(r.profile.type).toBe('openai-compatible');

    const aliasSettings: Settings = { provider: 'glm', providers: { glm: { model: 'glm-4-air' } } };
    const r2 = resolveModelConfig(aliasSettings, {}, { ZHIPUAI_API_KEY: 'k' });
    expect(r2.providerName).toBe('zhipu');
    expect(r2.model).toBe('glm-4-air');
  });

  it('缺失 provider / 模型 / 未知 provider 给出 ConfigError', () => {
    expect(() => resolveModelConfig({}, {}, {})).toThrow(/未配置模型 provider/);
    expect(() => resolveModelConfig({}, { provider: 'nope' }, {})).toThrow(/未知的 provider/);
    expect(() => resolveModelConfig({ provider: 'ollama' }, {}, {})).toThrow(/未指定模型/);
  });

  it('redactProfile 脱敏 apiKey 与敏感 header', () => {
    const p = redactProfile({ apiKey: 'secret', headers: { Authorization: 'Bearer x', 'x-trace': 'ok' } });
    expect(p.apiKey).toBe('***');
    expect(p.headers!.Authorization).toBe('***');
    expect(p.headers!['x-trace']).toBe('ok');
  });
});

describe('parseArgs', () => {
  it('解析常用参数与子命令', () => {
    const a = parseArgs([
      '-p',
      '--output-format',
      'json',
      '-m',
      'deepseek-reasoner',
      '--allowedTools',
      'Read,Bash(git status:*)',
      '修一下',
      'bug',
    ]);
    expect(a.print).toBe(true);
    expect(a.outputFormat).toBe('json');
    expect(a.model).toBe('deepseek-reasoner');
    expect(a.allowedTools).toEqual(['Read', 'Bash(git status:*)']);
    expect(a.prompt).toBe('修一下 bug');

    const b = parseArgs(['sessions']);
    expect(b.subcommand).toBe('sessions');

    const c = parseArgs(['--resume=abc123', '--permission-mode', 'plan']);
    expect(c.resumeFlag).toBe(true);
    expect(c.resume).toBe('abc123');
    expect(c.permissionMode).toBe('plan');

    const d = parseArgs(['-r']);
    expect(d.resumeFlag).toBe(true);
    expect(d.resume).toBe('');

    const e = parseArgs(['-c', '--', '--not-a-flag']);
    expect(e.continueSession).toBe(true);
    expect(e.prompt).toBe('--not-a-flag');
  });

  it('非法参数抛错', () => {
    expect(() => parseArgs(['--permission-mode', 'yolo'])).toThrow(/无效的权限模式/);
    expect(() => parseArgs(['--unknown-flag'])).toThrow(/未知参数/);
    expect(() => parseArgs(['--model'])).toThrow(/需要一个值/);
    expect(() => parseArgs(['--max-turns', '0'])).toThrow(/正整数/);
    expect(() => parseArgs(['--output-format', 'yaml'])).toThrow(/只支持 text、json 或 stream-json/);
    expect(parseArgs(['-p', 'x', '--output-format', 'stream-json']).outputFormat).toBe('stream-json');
  });
});
