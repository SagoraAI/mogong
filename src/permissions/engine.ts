import path from 'node:path';
import type { PermissionMode } from '../config/settings.js';
import { mogongHome } from '../config/settings.js';
import { isWithinDir, realCwd, resolveInputPath, resolveRealTarget, toPosix } from '../tools/paths.js';
import { type CallInfo, type ParsedRule, ruleMatches } from './rules.js';

export interface PermissionRequest {
  toolName: string;
  input: unknown;
  summary: string;
  readOnly: boolean;
  /** 权限规则匹配用资源（Bash 命令、URL 等） */
  resource?: string;
  /** 涉及的路径（原始输入路径，内部解析） */
  paths?: string[];
}

export type DecisionBehavior = 'allow' | 'deny' | 'ask';

/** Shift+Tab 循环切换的权限模式（不含 bypassPermissions，避免误入跳过审批的危险模式） */
export const MODE_CYCLE: PermissionMode[] = ['default', 'acceptEdits', 'plan'];

export function nextPermissionMode(mode: PermissionMode): PermissionMode {
  const idx = MODE_CYCLE.indexOf(mode);
  if (idx === -1) return 'default';
  return MODE_CYCLE[(idx + 1) % MODE_CYCLE.length]!;
}

export interface Decision {
  behavior: DecisionBehavior;
  reason: string;
  rule?: string;
}

export interface ApprovalRequest {
  toolName: string;
  input: unknown;
  summary: string;
  reason?: string;
}

export interface ApprovalResponse {
  approved: boolean;
  always?: boolean;
  reason?: string;
}

export type Approver = (req: ApprovalRequest) => Promise<ApprovalResponse>;

export interface PermissionEngineOptions {
  cwd: string;
  rules?: ParsedRule[];
  mode?: PermissionMode;
}

// ---------------------------------------------------------------------------
// 危险命令检测
// ---------------------------------------------------------------------------

/** 检测递归删除根目录 / 主目录（rm -rf /、rm -rf ~、rm -r -f $HOME 等） */
function isDangerousRm(command: string): boolean {
  const segments = command.split(/&&|\|\||;|\|/);
  for (const seg of segments) {
    const tokens = seg.trim().split(/\s+/).filter(Boolean);
    const rmIdx = tokens.findIndex((t) => t === 'rm' || t.endsWith('/rm'));
    if (rmIdx === -1) continue;
    let recursive = false;
    const targets: string[] = [];
    for (const tok of tokens.slice(rmIdx + 1)) {
      if (tok.startsWith('-') && tok !== '--') {
        if (/^-[a-zA-Z]*[rR][a-zA-Z]*$/.test(tok) || tok === '--recursive') recursive = true;
      } else {
        targets.push(tok);
      }
    }
    if (!recursive) continue;
    for (const raw of targets) {
      const norm = raw.replace(/\/+$/, '') || '/';
      if (
        ['/', '/*', '~', '~/', '~/*', '$HOME', '$HOME/*', '${HOME}', '${HOME}/*'].includes(norm) ||
        norm === '$HOME'
      ) {
        return true;
      }
    }
  }
  return false;
}

const DANGEROUS_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /\bmkfs(?:\.[a-z0-9]+)?\b/, reason: '格式化文件系统（mkfs）' },
  { re: /\bdd\b[^\n]*\bof=\/dev\//, reason: '直接写入块设备（dd of=/dev/…）' },
  { re: />\s*\/dev\/(?:sd|nvme|hd|vd|xvd|disk)/, reason: '重定向写入块设备' },
  { re: /\b(?:shutdown|reboot|halt|poweroff)\b/, reason: '关机 / 重启系统' },
  { re: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, reason: 'fork 炸弹' },
];

/** 返回危险原因；安全则返回 null */
function isDangerousWindowsDelete(command: string): boolean {
  // rd /s /q C:\ 或 rmdir /s C:\、del /s /q C:\
  if (/\b(?:rd|rmdir)\b[^\n]*\/s\b/i.test(command)) {
    if (/[A-Za-z]:\\?(?:\s|"|$)/.test(command) || /\\\\(?:\s|"|$)/.test(command)) return true;
  }
  if (/\bdel\b[^\n]*\/s\b/i.test(command)) {
    if (/[A-Za-z]:\\?(?:\s|"|$)/.test(command)) return true;
  }
  return false;
}

export function checkDangerousCommand(command: string): string | null {
  if (isDangerousRm(command)) return '递归删除根目录或主目录';
  if (isDangerousWindowsDelete(command)) return '递归删除磁盘根目录';
  for (const p of DANGEROUS_PATTERNS) {
    if (p.re.test(command)) return p.reason;
  }
  return null;
}

// ---------------------------------------------------------------------------
// 权限引擎
// ---------------------------------------------------------------------------

export class PermissionEngine {
  readonly cwd: string;
  private readonly realCwdPath: string;
  private rules: ParsedRule[];
  private currentMode: PermissionMode;

  constructor(opts: PermissionEngineOptions) {
    this.cwd = opts.cwd;
    this.realCwdPath = realCwd(opts.cwd);
    this.rules = [...(opts.rules ?? [])];
    this.currentMode = opts.mode ?? 'default';
  }

  get mode(): PermissionMode {
    return this.currentMode;
  }

  setMode(mode: PermissionMode): void {
    this.currentMode = mode;
  }

  getRules(): ParsedRule[] {
    return [...this.rules];
  }

  addRules(rules: ParsedRule[]): void {
    this.rules.push(...rules);
  }

  /** 判定一次工具调用：硬拒绝 → deny → ask → allow → cwd 边界 → 模式默认 */
  check(req: PermissionRequest): Decision {
    const call: CallInfo = {
      toolName: req.toolName,
      resource: req.resource,
      paths: req.paths,
      input: req.input,
      cwd: this.cwd,
    };

    // 1. 内置硬拒绝（不可被规则覆盖）
    const hard = this.hardDeny(req);
    if (hard) return { behavior: 'deny', reason: hard };

    // 2~4. 用户规则：deny > ask > allow
    const find = (behavior: ParsedRule['behavior']): ParsedRule | undefined =>
      this.rules.find((r) => r.behavior === behavior && ruleMatches(r, call));

    const denied = find('deny');
    if (denied) return { behavior: 'deny', reason: `命中 deny 规则 ${denied.raw}`, rule: denied.raw };
    const asked = find('ask');
    if (asked) return { behavior: 'ask', reason: `命中 ask 规则 ${asked.raw}`, rule: asked.raw };
    const allowed = find('allow');
    if (allowed) return { behavior: 'allow', reason: `命中 allow 规则 ${allowed.raw}`, rule: allowed.raw };

    // 5. 路径越界 → ask
    if (req.paths && req.paths.length > 0) {
      for (const p of req.paths) {
        const target = resolveRealTarget(resolveInputPath(p, this.cwd));
        if (!isWithinDir(this.realCwdPath, target)) {
          return { behavior: 'ask', reason: `路径在工作目录之外：${target}` };
        }
      }
    }

    // 6. 模式默认
    if (this.currentMode === 'plan') {
      return req.readOnly
        ? { behavior: 'allow', reason: 'plan 模式：只读工具放行' }
        : { behavior: 'deny', reason: 'plan 模式只读：禁止执行非只读工具' };
    }
    if (this.currentMode === 'bypassPermissions') {
      return { behavior: 'allow', reason: 'bypassPermissions 模式放行' };
    }
    if (req.readOnly) return { behavior: 'allow', reason: '只读工具自动放行' };
    if (this.currentMode === 'acceptEdits' && (req.toolName === 'Edit' || req.toolName === 'Write')) {
      return { behavior: 'allow', reason: 'acceptEdits 模式：自动放行文件编辑' };
    }
    return { behavior: 'ask', reason: '需要用户批准' };
  }

  /** 为“总是允许”生成一条会话级 allow 规则 */
  buildSessionRule(req: PermissionRequest): ParsedRule {
    let spec: string | undefined;
    if (req.toolName === 'Bash' && req.resource) {
      spec = req.resource.trim().replace(/\s+/g, ' ');
    } else if (req.paths && req.paths.length > 0) {
      const abs = resolveInputPath(req.paths[0]!, this.cwd);
      const rel = path.relative(this.cwd, abs);
      spec = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? toPosix(rel) : abs;
    }
    const raw = spec !== undefined ? `${req.toolName}(${spec})` : req.toolName;
    return spec !== undefined
      ? { raw, tool: req.toolName, spec, behavior: 'allow', source: 'session' }
      : { raw, tool: req.toolName, behavior: 'allow', source: 'session' };
  }

  private hardDeny(req: PermissionRequest): string | null {
    if (req.toolName === 'Bash' && typeof req.resource === 'string') {
      const reason = checkDangerousCommand(req.resource);
      if (reason) return `危险命令已拒绝：${reason}`;
    }
    if ((req.toolName === 'Write' || req.toolName === 'Edit') && req.paths && req.paths.length > 0) {
      const home = path.resolve(mogongHome());
      for (const p of req.paths) {
        const real = resolveRealTarget(resolveInputPath(p, this.cwd));
        const segments = toPosix(real).split('/');
        if (segments.includes('.git')) return `禁止写入 .git 目录：${real}`;
        if (isWithinDir(home, real)) return `禁止写入墨工配置目录：${real}`;
      }
    }
    return null;
  }
}

/** 非交互模式（-p）的默认审批回调：一律拒绝并说明如何放行 */
export const denyAllApprover: Approver = async () => ({
  approved: false,
  reason:
    '非交互模式（-p）下无法询问用户。可用 --allowedTools 添加允许规则，或使用 --permission-mode acceptEdits / bypassPermissions',
});
