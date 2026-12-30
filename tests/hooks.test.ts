import { describe, expect, it } from 'vitest';
import type { HooksConfig } from '../src/config/settings.js';
import { HookRunner, matcherMatches } from '../src/hooks/runner.js';

const posixOnly = process.platform !== 'win32';

describe.skipIf(!posixOnly)('HookRunner', () => {
  it('未配置 hooks 时直接放行', async () => {
    const runner = new HookRunner({}, process.cwd());
    expect(runner.has('PreToolUse')).toBe(false);
    const res = await runner.run('PreToolUse', { tool_name: 'Bash' });
    expect(res).toEqual({ blocked: false, additionalContext: [], notices: [] });
  });

  it('退出码 0 + JSON additionalContext 注入上下文', async () => {
    const config: HooksConfig = {
      PostToolUse: [
        {
          matcher: 'Edit',
          hooks: [{ type: 'command', command: `echo '{"additionalContext":"lint 通过"}'` }],
        },
      ],
    };
    const runner = new HookRunner(config, process.cwd());
    const res = await runner.run('PostToolUse', { tool_name: 'Edit', tool_input: {} });
    expect(res.blocked).toBe(false);
    expect(res.additionalContext).toEqual(['lint 通过']);
  });

  it('退出码 2 阻断并把 stderr 作为原因', async () => {
    const config: HooksConfig = {
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo "禁止执行该命令" >&2; exit 2' }] }],
    };
    const runner = new HookRunner(config, process.cwd());
    const res = await runner.run('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } });
    expect(res.blocked).toBe(true);
    expect(res.reason).toContain('禁止执行该命令');
  });

  it('退出码 0 + JSON decision=block 阻断', async () => {
    const config: HooksConfig = {
      PreToolUse: [
        {
          hooks: [{ type: 'command', command: `echo '{"decision":"block","reason":"策略不允许"}'` }],
        },
      ],
    };
    const runner = new HookRunner(config, process.cwd());
    const res = await runner.run('PreToolUse', { tool_name: 'Write' });
    expect(res.blocked).toBe(true);
    expect(res.reason).toBe('策略不允许');
  });

  it('非零退出码（非 2）只告警不阻断', async () => {
    const config: HooksConfig = {
      PreToolUse: [{ hooks: [{ type: 'command', command: 'echo oops >&2; exit 1' }] }],
    };
    const runner = new HookRunner(config, process.cwd());
    const res = await runner.run('PreToolUse', { tool_name: 'Read' });
    expect(res.blocked).toBe(false);
    expect(res.notices).toHaveLength(1);
    expect(res.notices[0]).toContain('非零退出码 1');
  });

  it('matcher 过滤工具名，命中才执行', async () => {
    const config: HooksConfig = {
      PreToolUse: [{ matcher: 'Bash|Edit', hooks: [{ type: 'command', command: 'exit 2' }] }],
    };
    const runner = new HookRunner(config, process.cwd());
    expect((await runner.run('PreToolUse', { tool_name: 'Read' })).blocked).toBe(false);
    expect((await runner.run('PreToolUse', { tool_name: 'Bash' })).blocked).toBe(true);
    expect((await runner.run('PreToolUse', { tool_name: 'Edit' })).blocked).toBe(true);
    expect(matcherMatches(undefined, 'Anything')).toBe(true);
    expect(matcherMatches('*', 'Anything')).toBe(true);
    expect(matcherMatches('Bash', 'BashTool')).toBe(false);
  });

  it('stdin 载荷包含事件名、cwd 与工具信息', async () => {
    // 该 hook 回显收到的 JSON 中的 tool_name，通过 decision 的 reason 带回来
    const script = `node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{const p=JSON.parse(d);console.log(JSON.stringify({decision:"block",reason:[p.hook_event_name,p.tool_name,p.tool_input&&p.tool_input.command,p.cwd?"cwd-ok":""].join("|")}))})'`;
    const config: HooksConfig = { PreToolUse: [{ hooks: [{ type: 'command', command: script }] }] };
    const runner = new HookRunner(config, process.cwd());
    const res = await runner.run('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } });
    expect(res.blocked).toBe(true);
    expect(res.reason).toBe(`PreToolUse|Bash|ls|cwd-ok`);
  });

  it('超时的 hook 仅告警', async () => {
    const config: HooksConfig = {
      PreToolUse: [{ hooks: [{ type: 'command', command: 'sleep 3', timeout: 1 }] }],
    };
    const runner = new HookRunner(config, process.cwd());
    const res = await runner.run('PreToolUse', { tool_name: 'Read' });
    expect(res.blocked).toBe(false);
    expect(res.notices.join('\n')).toContain('超时');
  });
});
