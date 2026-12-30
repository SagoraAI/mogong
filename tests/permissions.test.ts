import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  checkDangerousCommand,
  denyAllApprover,
  PermissionEngine,
  type PermissionRequest,
} from '../src/permissions/engine.js';
import {
  buildRules,
  matchBashSpec,
  matchPathSpec,
  matchToolName,
  parseRuleString,
  ruleMatches,
} from '../src/permissions/rules.js';

let cwd: string;
let home: string;
let savedHome: string | undefined;

beforeEach(() => {
  savedHome = process.env.MOGONG_HOME;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'mogong-home-'));
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mogong-perm-'));
  process.env.MOGONG_HOME = home;
});

afterEach(() => {
  if (savedHome === undefined) delete process.env.MOGONG_HOME;
  else process.env.MOGONG_HOME = savedHome;
  fs.rmSync(cwd, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

function req(overrides: Partial<PermissionRequest>): PermissionRequest {
  return { toolName: 'Read', input: {}, summary: 's', readOnly: true, ...overrides };
}

describe('规则解析与匹配', () => {
  it('parseRuleString 解析 Tool 与 Tool(spec)', () => {
    expect(parseRuleString('Read', 'allow', 'settings')).toEqual({
      raw: 'Read',
      tool: 'Read',
      behavior: 'allow',
      source: 'settings',
    });
    expect(parseRuleString('Bash(git status:*)', 'allow', 'settings')).toEqual({
      raw: 'Bash(git status:*)',
      tool: 'Bash',
      spec: 'git status:*',
      behavior: 'allow',
      source: 'settings',
    });
    expect(parseRuleString('Edit(src/**)', 'deny', 'cli')).toMatchObject({
      tool: 'Edit',
      spec: 'src/**',
      behavior: 'deny',
    });
    const mcpRule = parseRuleString('mcp__github__create_issue', 'ask', 'session');
    expect(mcpRule).toMatchObject({ tool: 'mcp__github__create_issue', behavior: 'ask' });
    expect(mcpRule.spec).toBeUndefined();
  });

  it('matchToolName：精确、通配、mcp 前缀', () => {
    expect(matchToolName('Read', 'Read')).toBe(true);
    expect(matchToolName('Read', 'Write')).toBe(false);
    expect(matchToolName('*', 'Bash')).toBe(true);
    expect(matchToolName('mcp__github__*', 'mcp__github__create_issue')).toBe(true);
    expect(matchToolName('mcp__github__*', 'mcp__gitlab__x')).toBe(false);
    expect(matchToolName('mcp__github', 'mcp__github__create_issue')).toBe(true);
    expect(matchToolName('mcp__github', 'mcp__github_extra__x')).toBe(false);
  });

  it('matchBashSpec：前缀通配与精确匹配', () => {
    expect(matchBashSpec('git status:*', 'git status')).toBe(true);
    expect(matchBashSpec('git status:*', 'git status -s')).toBe(true);
    expect(matchBashSpec('git status:*', 'git statusx')).toBe(false);
    expect(matchBashSpec('npm test', 'npm   test')).toBe(true);
    expect(matchBashSpec('npm test', 'npm test -- --watch')).toBe(false);
  });

  it('matchPathSpec：相对路径 glob 与绝对路径', () => {
    expect(matchPathSpec('src/**', path.join(cwd, 'src/a/b.ts'), cwd)).toBe(true);
    expect(matchPathSpec('src/**', path.join(cwd, 'lib/a.ts'), cwd)).toBe(false);
    expect(matchPathSpec('*.md', path.join(cwd, 'docs/a.md'), cwd)).toBe(true);
    expect(matchPathSpec(path.join(cwd, 'data/**'), path.join(cwd, 'data/x.json'), cwd)).toBe(true);
  });

  it('ruleMatches 针对不同工具', () => {
    const bashAllow = parseRuleString('Bash(npm test:*)', 'allow', 'settings');
    expect(ruleMatches(bashAllow, { toolName: 'Bash', resource: 'npm test -- --watch', cwd })).toBe(true);
    expect(ruleMatches(bashAllow, { toolName: 'Bash', resource: 'rm -rf tmp', cwd })).toBe(false);

    const editRule = parseRuleString('Edit(src/**)', 'allow', 'settings');
    expect(ruleMatches(editRule, { toolName: 'Edit', paths: ['src/a.ts'], cwd })).toBe(true);
    expect(ruleMatches(editRule, { toolName: 'Edit', paths: ['lib/a.ts'], cwd })).toBe(false);

    const mcpRule = parseRuleString('mcp__srv__*', 'allow', 'settings');
    expect(ruleMatches(mcpRule, { toolName: 'mcp__srv__echo', cwd })).toBe(true);
  });

  it('buildRules 按 deny → ask → allow 输出并带来源', () => {
    const rules = buildRules({ allow: ['Read'], deny: ['Bash(rm:*)'], ask: ['Edit'], source: 'cli' });
    expect(rules.map((r) => r.behavior)).toEqual(['deny', 'ask', 'allow']);
    expect(rules.every((r) => r.source === 'cli')).toBe(true);
  });
});

describe('危险命令检测', () => {
  it('拒绝破坏性命令', () => {
    expect(checkDangerousCommand('rm -rf /')).toBeTruthy();
    expect(checkDangerousCommand('sudo rm -rf ~')).toBeTruthy();
    expect(checkDangerousCommand('rm -r -f $HOME')).toBeTruthy();
    expect(checkDangerousCommand('rm -rf /*')).toBeTruthy();
    expect(checkDangerousCommand('mkfs.ext4 /dev/sda1')).toBeTruthy();
    expect(checkDangerousCommand('dd if=/dev/zero of=/dev/sda')).toBeTruthy();
    expect(checkDangerousCommand('echo x > /dev/sda')).toBeTruthy();
    expect(checkDangerousCommand('shutdown -h now')).toBeTruthy();
    expect(checkDangerousCommand(':(){ :|:& };:')).toBeTruthy();
  });

  it('放行普通命令', () => {
    expect(checkDangerousCommand('rm -rf ./build')).toBeNull();
    expect(checkDangerousCommand('rm -rf node_modules')).toBeNull();
    expect(checkDangerousCommand('rm file.txt')).toBeNull();
    expect(checkDangerousCommand('git status')).toBeNull();
    expect(checkDangerousCommand('echo hello')).toBeNull();
    expect(checkDangerousCommand('ls ~/projects')).toBeNull();
  });
});

describe('PermissionEngine', () => {
  it('default 模式：只读放行，副作用需审批', () => {
    const engine = new PermissionEngine({ cwd });
    expect(engine.check(req({ toolName: 'Read' })).behavior).toBe('allow');
    expect(engine.check(req({ toolName: 'Grep', readOnly: true })).behavior).toBe('allow');
    expect(engine.check(req({ toolName: 'Write', readOnly: false, paths: ['a.txt'] })).behavior).toBe('ask');
    expect(engine.check(req({ toolName: 'Bash', readOnly: false, resource: 'ls' })).behavior).toBe('ask');
  });

  it('acceptEdits 放行 Edit/Write，Bash 仍需审批', () => {
    const engine = new PermissionEngine({ cwd, mode: 'acceptEdits' });
    expect(engine.check(req({ toolName: 'Edit', readOnly: false, paths: ['a.ts'] })).behavior).toBe('allow');
    expect(engine.check(req({ toolName: 'Write', readOnly: false, paths: ['a.ts'] })).behavior).toBe('allow');
    expect(engine.check(req({ toolName: 'Bash', readOnly: false, resource: 'ls' })).behavior).toBe('ask');
  });

  it('plan 模式只读；bypassPermissions 放行', () => {
    const plan = new PermissionEngine({ cwd, mode: 'plan' });
    expect(plan.check(req({ toolName: 'Read' })).behavior).toBe('allow');
    const denied = plan.check(req({ toolName: 'Write', readOnly: false, paths: ['a.ts'] }));
    expect(denied.behavior).toBe('deny');
    expect(denied.reason).toContain('plan');

    const bypass = new PermissionEngine({ cwd, mode: 'bypassPermissions' });
    expect(bypass.check(req({ toolName: 'Bash', readOnly: false, resource: 'ls' })).behavior).toBe('allow');
  });

  it('规则优先级：硬拒绝 > deny > ask > allow', () => {
    const rules = buildRules({
      allow: ['Bash(rm -rf /)', 'Bash(npm test:*)', 'Bash(git:*)'],
      deny: ['Bash(npm test:*)', 'Bash(rm -rf /)'],
      ask: ['Bash(git:*)'],
      source: 'settings',
    });
    const engine = new PermissionEngine({ cwd, rules });
    // 硬拒绝：即使有 allow 规则也拒绝
    const hard = engine.check(req({ toolName: 'Bash', readOnly: false, resource: 'rm -rf /' }));
    expect(hard.behavior).toBe('deny');
    expect(hard.reason).toContain('危险命令');
    // deny 覆盖 allow
    const d = engine.check(req({ toolName: 'Bash', readOnly: false, resource: 'npm test' }));
    expect(d.behavior).toBe('deny');
    expect(d.reason).toContain('deny 规则');
    // ask 优先于 allow
    const a = engine.check(req({ toolName: 'Bash', readOnly: false, resource: 'git status' }));
    expect(a.behavior).toBe('ask');
    expect(a.reason).toContain('ask 规则');
    // allow
    const engine2 = new PermissionEngine({
      cwd,
      rules: buildRules({ allow: ['Bash(npm test:*)', 'Edit(src/**)'], source: 'settings' }),
    });
    expect(engine2.check(req({ toolName: 'Bash', readOnly: false, resource: 'npm test -- --watch' })).behavior).toBe(
      'allow',
    );
    expect(engine2.check(req({ toolName: 'Edit', readOnly: false, paths: ['src/a.ts'] })).behavior).toBe('allow');
    expect(engine2.check(req({ toolName: 'Edit', readOnly: false, paths: ['lib/a.ts'] })).behavior).toBe('ask');
  });

  it('硬拒绝：写 .git 与墨工配置目录', () => {
    const engine = new PermissionEngine({ cwd, mode: 'bypassPermissions' });
    const git = engine.check(req({ toolName: 'Edit', readOnly: false, paths: ['.git/config'] }));
    expect(git.behavior).toBe('deny');
    expect(git.reason).toContain('.git');

    const homeWrite = engine.check(
      req({ toolName: 'Write', readOnly: false, paths: [path.join(home, 'settings.json')] }),
    );
    expect(homeWrite.behavior).toBe('deny');
    expect(homeWrite.reason).toContain('配置目录');
  });

  it('工作目录之外的路径升级为 ask；显式 allow 规则可放行', () => {
    const outside = path.join(os.tmpdir(), `outside-${Date.now()}.txt`);
    const engine = new PermissionEngine({ cwd });
    const res = engine.check(req({ toolName: 'Read', readOnly: true, paths: [outside] }));
    expect(res.behavior).toBe('ask');
    expect(res.reason).toContain('工作目录之外');

    const withRule = new PermissionEngine({
      cwd,
      rules: buildRules({ allow: [`Read(${outside})`], source: 'settings' }),
    });
    expect(withRule.check(req({ toolName: 'Read', readOnly: true, paths: [outside] })).behavior).toBe('allow');
  });

  it('会话级规则：buildSessionRule 与 addRules', () => {
    const engine = new PermissionEngine({ cwd });
    const bashReq = req({ toolName: 'Bash', readOnly: false, resource: 'ls -la' });
    engine.addRules([engine.buildSessionRule(bashReq)]);
    expect(engine.check(bashReq).behavior).toBe('allow');
    expect(engine.check(req({ toolName: 'Bash', readOnly: false, resource: 'ls' })).behavior).toBe('ask');

    const writeReq = req({ toolName: 'Write', readOnly: false, paths: ['out/a.txt'] });
    engine.addRules([engine.buildSessionRule(writeReq)]);
    expect(engine.check(writeReq).behavior).toBe('allow');
    expect(engine.check(req({ toolName: 'Write', readOnly: false, paths: ['out/b.txt'] })).behavior).toBe('ask');

    const todoReq = req({ toolName: 'TodoWrite', readOnly: true, input: { todos: [] } });
    const rule = engine.buildSessionRule(todoReq);
    expect(rule.tool).toBe('TodoWrite');
    expect(rule.spec).toBeUndefined();
  });

  it('denyAllApprover 拒绝并给出提示', async () => {
    const res = await denyAllApprover({ toolName: 'Bash', input: {}, summary: 'ls' });
    expect(res.approved).toBe(false);
    expect(res.reason).toContain('--allowedTools');
  });
});
