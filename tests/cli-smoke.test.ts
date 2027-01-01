import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = path.join(root, 'dist', 'cli.js');
const mcpFixture = fileURLToPath(new URL('./fixtures/mcp-echo-server.mjs', import.meta.url));

beforeAll(() => {
  // 冒烟测试针对编译产物：先重新构建，保证 dist 与 src 一致
  execFileSync(process.execPath, [path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.json'], {
    cwd: root,
    stdio: 'ignore',
  });
}, 120000);

interface Project {
  rootDir: string;
  cwd: string;
  home: string;
}

function setupProject(script: unknown[], extraSettings: Record<string, unknown> = {}): Project {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mogong-cli-'));
  const cwd = path.join(rootDir, 'proj');
  const home = path.join(rootDir, 'home');
  fs.mkdirSync(path.join(cwd, '.mogong'), { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const settings = {
    provider: 'mock',
    model: 'mock',
    providers: { mock: { type: 'mock', script } },
    ...extraSettings,
  };
  fs.writeFileSync(path.join(cwd, '.mogong', 'settings.json'), JSON.stringify(settings));
  return { rootDir, cwd, home };
}

function runCli(
  project: Project,
  args: string[],
  opts: { input?: string; extraEnv?: Record<string, string> } = {},
): { status: number | null; stdout: string; stderr: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, MOGONG_HOME: project.home, ...(opts.extraEnv ?? {}) };
  delete env.MOGONG_PROVIDER;
  delete env.MOGONG_MODEL;
  delete env.MOGONG_API_KEY;
  delete env.MOGONG_PERMISSION_MODE;
  delete env.DEEPSEEK_API_KEY;
  delete env.OPENAI_API_KEY;
  delete env.MOONSHOT_API_KEY;
  delete env.MOGONG_LANG;
  delete env.MOGONG_LANGUAGE;
  if (opts.extraEnv) Object.assign(env, opts.extraEnv);
  const res = spawnSync(process.execPath, [cli, ...args], {
    cwd: project.cwd,
    env,
    encoding: 'utf8',
    input: opts.input,
    timeout: 30000,
  });
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

describe('CLI 冒烟（mock provider）', () => {
  it('--help / --version 与非法参数', () => {
    const project = setupProject([{ text: 'x' }]);
    const help = runCli(project, ['--help']);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('墨工 Mogong');
    expect(help.stdout).toContain('--permission-mode');

    const version = runCli(project, ['--version']);
    expect(version.status).toBe(0);
    expect(version.stdout.trim()).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);

    const bad = runCli(project, ['--no-such-flag']);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('未知参数');
  });

  it('-p 文本模式：正文写 stdout，退出码 0', () => {
    const project = setupProject([{ text: '你好，这是 mock 的回答。' }]);
    const res = runCli(project, ['-p', '打个招呼']);
    expect(res.status).toBe(0);
    expect(res.stdout.trim()).toBe('你好，这是 mock 的回答。');
    expect(res.stderr).not.toContain('[tool]');
  });

  it('-p JSON 模式：输出 result / session_id / usage / num_turns', () => {
    const project = setupProject([{ text: 'JSON 回答' }]);
    const res = runCli(project, ['-p', '测试', '--output-format', 'json']);
    expect(res.status).toBe(0);
    const payload = JSON.parse(res.stdout);
    expect(payload.result).toBe('JSON 回答');
    expect(typeof payload.session_id).toBe('string');
    expect(payload.provider).toBe('mock');
    expect(payload.model).toBe('mock');
    expect(payload.num_turns).toBe(1);
    expect(payload.is_error).toBe(false);
    expect(payload.usage.inputTokens).toBeGreaterThan(0);
  });

  it('-p --output-format stream-json 输出 NDJSON 事件流', () => {
    const project = setupProject([
      { toolUse: [{ name: 'TodoWrite', input: { todos: [{ content: '做事', status: 'in_progress' }] } }] },
      { text: '完成' },
    ]);
    const res = runCli(project, ['-p', '开始', '--output-format', 'stream-json']);
    expect(res.status).toBe(0);
    const events = res.stdout
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    const types = events.map((e) => e.type);
    expect(types).toContain('turn_start');
    expect(types).toContain('tool_start');
    expect(types).toContain('tool_end');
    expect(types).toContain('todos');
    expect(types).toContain('text_delta');
    expect(events[events.length - 1]).toMatchObject({ type: 'done', reason: 'completed', turns: 2 });
    expect(
      events
        .filter((e) => e.type === 'text_delta')
        .map((e) => e.text)
        .join(''),
    ).toBe('完成');
  });

  it('从 stdin 读取提示词', () => {
    const project = setupProject([{ text: '收到 stdin' }]);
    const res = runCli(project, ['-p'], { input: '来自管道的提示' });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('收到 stdin');
  });

  it('acceptEdits 模式下 -p 可写文件；工具日志写 stderr', () => {
    const project = setupProject([
      { toolUse: [{ name: 'Write', input: { file_path: 'out.txt', content: 'written by tool' } }] },
      { text: '完成' },
    ]);
    const res = runCli(project, ['-p', '写文件', '--permission-mode', 'acceptEdits']);
    expect(res.status).toBe(0);
    expect(fs.readFileSync(path.join(project.cwd, 'out.txt'), 'utf8')).toBe('written by tool');
    expect(res.stdout.trim()).toBe('完成');
    expect(res.stderr).toContain('[tool] Write');
    expect(res.stderr).toContain('[tool] Write: done');
  });

  it('默认模式下 -p 未授权操作被拒绝（不写文件）', () => {
    const project = setupProject([
      { toolUse: [{ name: 'Write', input: { file_path: 'nope.txt', content: 'x' } }] },
      { text: '好的' },
    ]);
    const res = runCli(project, ['-p', '写文件']);
    expect(res.status).toBe(0);
    expect(fs.existsSync(path.join(project.cwd, 'nope.txt'))).toBe(false);
    expect(res.stderr).toContain('(denied)');
    expect(res.stderr).toContain('[permission] Write');
  });

  it('--allowedTools 放行指定 Bash 命令', () => {
    const project = setupProject([
      { toolUse: [{ name: 'Bash', input: { command: 'echo hi > b.txt' } }] },
      { text: 'ok' },
    ]);
    const res = runCli(project, ['-p', '执行', '--allowedTools', 'Bash(echo hi > b.txt)']);
    expect(res.status).toBe(0);
    expect(fs.readFileSync(path.join(project.cwd, 'b.txt'), 'utf8').trim()).toBe('hi');
  });

  it('sessions 子命令列出会话；--resume 恢复并累计用量', () => {
    const project = setupProject([{ text: '第一次回答' }]);
    const first = runCli(project, ['-p', '记住我', '--output-format', 'json']);
    const firstPayload = JSON.parse(first.stdout);
    const sessionId: string = firstPayload.session_id;

    const list = runCli(project, ['sessions']);
    expect(list.status).toBe(0);
    expect(list.stdout).toContain(sessionId);
    expect(list.stdout).toContain('记住我');

    const second = runCli(project, ['-p', '继续', '--output-format', 'json', '--resume', sessionId.slice(0, 8)]);
    expect(second.status).toBe(0);
    const secondPayload = JSON.parse(second.stdout);
    expect(secondPayload.session_id).toBe(sessionId);
    expect(secondPayload.usage.inputTokens).toBe(200); // 两次请求累计
    expect(secondPayload.num_turns).toBe(1);

    const cont = runCli(project, ['-p', '再来', '--output-format', 'json', '--continue']);
    const contPayload = JSON.parse(cont.stdout);
    expect(contPayload.session_id).toBe(sessionId);
    expect(contPayload.usage.inputTokens).toBe(300);
  });

  it('mcp 子命令列出已连接的 server 与工具，失败的 server 标记未连接', () => {
    const project = setupProject([{ text: 'x' }], {
      mcpServers: {
        echo: { command: process.execPath, args: [mcpFixture] },
        broken: { command: 'definitely-not-a-real-command-mogong-test' },
      },
    });
    const res = runCli(project, ['mcp']);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('● echo');
    expect(res.stdout).toContain('已连接（2 个工具）');
    expect(res.stdout).toContain('mcp__echo__echo');
    expect(res.stdout).toContain('○ broken');
    expect(res.stdout).toContain('未连接');
  });

  it('config 子命令输出解析结果且脱敏 Key', () => {
    const project = setupProject([{ text: 'x' }], {
      providers: { mock: { type: 'mock', script: [{ text: 'x' }], apiKey: 'super-secret-key-123' } },
    });
    const res = runCli(project, ['config']);
    expect(res.status).toBe(0);
    expect(res.stdout).not.toContain('super-secret-key-123');
    const parsed = JSON.parse(res.stdout);
    expect(parsed.resolved.provider).toBe('mock');
    expect(parsed.resolved.model).toBe('mock');
    expect(parsed.resolved.profile.apiKey).toBe('***');
    expect(parsed.settings_files_read.length).toBeGreaterThan(0);
  });

  it('缺少 provider 配置时给出可操作的中文错误', () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mogong-cli-empty-'));
    const cwd = path.join(rootDir, 'empty');
    const home = path.join(rootDir, 'home');
    fs.mkdirSync(cwd, { recursive: true });
    fs.mkdirSync(home, { recursive: true });
    const env: NodeJS.ProcessEnv = { ...process.env, MOGONG_HOME: home };
    for (const k of [
      'MOGONG_PROVIDER',
      'MOGONG_MODEL',
      'MOGONG_API_KEY',
      'DEEPSEEK_API_KEY',
      'DASHSCOPE_API_KEY',
      'ZHIPUAI_API_KEY',
      'MOONSHOT_API_KEY',
      'MINIMAX_API_KEY',
      'SILICONFLOW_API_KEY',
      'OPENROUTER_API_KEY',
      'OPENAI_API_KEY',
    ]) {
      delete env[k];
    }
    const res = spawnSync(process.execPath, [cli, '-p', 'hi'], { cwd, env, encoding: 'utf8', timeout: 30000 });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('未配置模型 provider');
    expect(res.stderr).toContain('DEEPSEEK_API_KEY');
  });

  it('plugin 子命令：add / list / search / remove', () => {
    const project = setupProject([{ text: 'x' }]);
    const pluginSrc = path.join(project.rootDir, 'my-plugin');
    fs.mkdirSync(path.join(pluginSrc, 'commands'), { recursive: true });
    fs.writeFileSync(
      path.join(pluginSrc, 'plugin.json'),
      JSON.stringify({ name: 'cli-plugin', version: '1.2.3', description: 'cli demo plugin' }),
    );
    fs.writeFileSync(path.join(pluginSrc, 'commands', 'hi.md'), '---\ndescription: hi\n---\nsay hi $ARGUMENTS');
    const add = runCli(project, ['plugin', 'add', pluginSrc]);
    expect(add.status).toBe(0);
    expect(add.stdout).toContain('cli-plugin@1.2.3');
    expect(fs.existsSync(path.join(project.home, 'plugins', 'cli-plugin', 'plugin.json'))).toBe(true);

    const list = runCli(project, ['plugin', 'list']);
    expect(list.status).toBe(0);
    expect(list.stdout).toContain('cli-plugin@1.2.3');
    expect(list.stdout).toContain('cli demo plugin');

    const registryFile = path.join(project.rootDir, 'registry.json');
    fs.writeFileSync(
      registryFile,
      JSON.stringify({ plugins: [{ name: 'cli-plugin', description: 'cli demo plugin', path: pluginSrc }] }),
    );
    const search = runCli(project, ['plugin', 'search', 'demo'], {
      extraEnv: { MOGONG_PLUGIN_REGISTRY: registryFile },
    });
    expect(search.status).toBe(0);
    expect(search.stdout).toContain('cli-plugin');

    const again = runCli(project, ['plugin', 'add', pluginSrc]);
    expect(again.status).toBe(1);
    expect(again.stderr).toContain('已安装');

    const rm = runCli(project, ['plugin', 'remove', 'cli-plugin']);
    expect(rm.status).toBe(0);
    expect(fs.existsSync(path.join(project.home, 'plugins', 'cli-plugin'))).toBe(false);
  });

  it('i18n：MOGONG_LANG=en 英文帮助与参数错误；settings.language=en 英文配置错误', () => {
    const project = setupProject([{ text: 'x' }]);
    const helpEn = runCli(project, ['--help'], { extraEnv: { MOGONG_LANG: 'en' } });
    expect(helpEn.status).toBe(0);
    expect(helpEn.stdout).toContain('Usage:');
    expect(helpEn.stdout).toContain('mogong acp');
    expect(helpEn.stdout).toContain('gemini');
    const badEn = runCli(project, ['--no-such-flag'], { extraEnv: { MOGONG_LANG: 'en' } });
    expect(badEn.status).toBe(1);
    expect(badEn.stderr).toContain('Unknown option');

    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mogong-cli-i18n-'));
    const cwd = path.join(rootDir, 'proj');
    const home = path.join(rootDir, 'home');
    fs.mkdirSync(path.join(cwd, '.mogong'), { recursive: true });
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(cwd, '.mogong', 'settings.json'), JSON.stringify({ language: 'en' }));
    const env: NodeJS.ProcessEnv = { ...process.env, MOGONG_HOME: home };
    for (const k of [
      'MOGONG_PROVIDER',
      'MOGONG_MODEL',
      'MOGONG_API_KEY',
      'DEEPSEEK_API_KEY',
      'DASHSCOPE_API_KEY',
      'ZHIPUAI_API_KEY',
      'MOONSHOT_API_KEY',
      'MINIMAX_API_KEY',
      'SILICONFLOW_API_KEY',
      'OPENROUTER_API_KEY',
      'OPENAI_API_KEY',
      'GEMINI_API_KEY',
      'MOGONG_LANG',
      'MOGONG_LANGUAGE',
    ]) {
      delete env[k];
    }
    const res = spawnSync(process.execPath, [cli, '-p', 'hi'], { cwd, env, encoding: 'utf8', timeout: 30000 });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('No model provider configured');
    expect(res.stderr).toContain('Config error:');
  });

  it('acp 子命令：stdio JSON-RPC 初始化握手', () => {
    const project = setupProject([{ text: 'x' }]);
    const input = `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } })}\n`;
    const res = runCli(project, ['acp'], { input });
    expect(res.status).toBe(0);
    const line = res.stdout
      .trim()
      .split('\n')
      .find((l) => l.startsWith('{'));
    expect(line).toBeTruthy();
    const msg = JSON.parse(line!);
    expect(msg.id).toBe(1);
    expect(msg.result.agentInfo.name).toBe('mogong');
  });
});
