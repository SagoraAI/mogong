import os from 'node:os';
import path from 'node:path';
import { globToRegExp, matchPathGlob, resolveInputPath, toPosix } from '../tools/paths.js';

export type RuleBehavior = 'allow' | 'deny' | 'ask';
export type RuleSource = 'settings' | 'cli' | 'session';

export interface ParsedRule {
  raw: string;
  tool: string;
  spec?: string;
  behavior: RuleBehavior;
  source: RuleSource;
}

export interface CallInfo {
  toolName: string;
  resource?: string;
  paths?: string[];
  input?: unknown;
  cwd: string;
}

const RULE_RE = /^([A-Za-z0-9_*:-]+)\s*(?:\(([\s\S]*)\))?$/;

/** 解析 "Tool" 或 "Tool(spec)" 形式的规则字符串 */
export function parseRuleString(raw: string, behavior: RuleBehavior, source: RuleSource): ParsedRule {
  const trimmed = raw.trim();
  const m = RULE_RE.exec(trimmed);
  if (!m) return { raw: trimmed, tool: trimmed, behavior, source };
  const tool = m[1]!;
  let spec: string | undefined = m[2];
  if (spec !== undefined) {
    spec = spec.trim();
    if (spec === '') spec = undefined;
  }
  return spec !== undefined ? { raw: trimmed, tool, spec, behavior, source } : { raw: trimmed, tool, behavior, source };
}

function wildcardToRegExp(pattern: string): RegExp {
  let src = '';
  for (const ch of pattern) {
    if (ch === '*') src += '.*';
    else src += /[\\^$.*+?()[\]{}|]/.test(ch) ? `\\${ch}` : ch;
  }
  return new RegExp(`^${src}$`);
}

/** 工具名匹配：精确、*、glob，以及 mcp__server 前缀匹配 */
export function matchToolName(pattern: string, toolName: string): boolean {
  if (pattern === '*' || pattern === toolName) return true;
  if (pattern.startsWith('mcp__') && !pattern.includes('*')) {
    if (toolName.startsWith(`${pattern}__`)) return true;
  }
  if (pattern.includes('*')) return wildcardToRegExp(pattern).test(toolName);
  return false;
}

const FILE_TOOLS = new Set(['Read', 'Write', 'Edit', 'Glob', 'Grep']);

function normalizeCommand(cmd: string): string {
  return cmd.trim().replace(/\s+/g, ' ');
}

/** Bash 规则：`xxx:*` 前缀匹配（等于 xxx 或以 "xxx " 开头），否则整条命令精确匹配 */
export function matchBashSpec(spec: string, command: string): boolean {
  const cmd = normalizeCommand(command);
  const s = normalizeCommand(spec);
  if (s.endsWith(':*')) {
    const prefix = s.slice(0, -2).trim();
    return cmd === prefix || cmd.startsWith(`${prefix} `);
  }
  return cmd === s;
}

function expandHome(spec: string): string {
  if (spec === '~') return os.homedir();
  if (spec.startsWith('~/')) return path.join(os.homedir(), spec.slice(2));
  return spec;
}

/** 文件类工具的路径 spec：以 ~ 或 / 开头按绝对路径匹配，否则相对 cwd 匹配 */
export function matchPathSpec(spec: string, absPath: string, cwd: string): boolean {
  const s = spec.trim();
  const absPosix = toPosix(path.resolve(absPath));
  if (s.startsWith('~') || path.isAbsolute(s)) {
    const pattern = toPosix(path.resolve(expandHome(s)));
    try {
      return globToRegExp(pattern).test(absPosix);
    } catch {
      return false;
    }
  }
  const rel = toPosix(path.relative(cwd, absPath));
  return matchPathGlob(s, rel);
}

/** 判断一条规则是否命中某次工具调用 */
export function ruleMatches(rule: ParsedRule, call: CallInfo): boolean {
  if (!matchToolName(rule.tool, call.toolName)) return false;
  if (rule.spec === undefined) return true;

  if (call.toolName === 'Bash') {
    return call.resource !== undefined && matchBashSpec(rule.spec, call.resource);
  }
  if (FILE_TOOLS.has(call.toolName)) {
    const paths = call.paths ?? [];
    return paths.some((p) => matchPathSpec(rule.spec!, resolveInputPath(p, call.cwd), call.cwd));
  }
  // 其他工具：spec 作为通配符匹配 resource 或序列化后的输入
  const subject = call.resource ?? (call.input !== undefined ? JSON.stringify(call.input) : '');
  return wildcardToRegExp(rule.spec).test(subject);
}

export interface BuildRulesInput {
  allow?: string[];
  deny?: string[];
  ask?: string[];
  source: RuleSource;
}

export function buildRules(input: BuildRulesInput): ParsedRule[] {
  const out: ParsedRule[] = [];
  for (const r of input.deny ?? []) out.push(parseRuleString(r, 'deny', input.source));
  for (const r of input.ask ?? []) out.push(parseRuleString(r, 'ask', input.source));
  for (const r of input.allow ?? []) out.push(parseRuleString(r, 'allow', input.source));
  return out;
}
