import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mogongHome } from '../config/settings.js';
import type { Message, ToolSpec } from '../core/types.js';
import { pluginContributionDirs } from '../plugins/registry.js';
import { parseFrontmatter } from '../utils/frontmatter.js';
import { projectMemoryPath } from './memory.js';

// ---------------------------------------------------------------------------
// Token 估算（CJK 感知）
// ---------------------------------------------------------------------------

function isCjkCodePoint(cp: number): boolean {
  return (
    (cp >= 0x2e80 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xff00 && cp <= 0xffef) ||
    (cp >= 0x20000 && cp <= 0x2fa1f)
  );
}

/**
 * 粗略估算文本 token 数：CJK 字符 ≈ 1.0 token/字，其他字符 ≈ 0.27 token/字符。
 * 只用于压缩阈值判定与 provider 未回报 usage 时的兜底。
 */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (isCjkCodePoint(cp)) cjk++;
    else other++;
  }
  return Math.ceil(cjk * 1.0 + other * 0.27);
}

export function estimateMessageTokens(msg: Message): number {
  let total = 4;
  for (const b of msg.content) {
    if (b.type === 'text') total += estimateTextTokens(b.text);
    else if (b.type === 'thinking') total += estimateTextTokens(b.thinking);
    else if (b.type === 'tool_use')
      total += 8 + estimateTextTokens(b.name) + estimateTextTokens(JSON.stringify(b.input ?? {}));
    else if (b.type === 'tool_result') total += 8 + estimateTextTokens(b.content);
  }
  return total;
}

export function estimateConversationTokens(system: string, messages: Message[], tools: ToolSpec[] = []): number {
  let total = estimateTextTokens(system) + 16;
  for (const m of messages) total += estimateMessageTokens(m);
  if (tools.length > 0) total += estimateTextTokens(JSON.stringify(tools));
  return total;
}

// ---------------------------------------------------------------------------
// 记忆文件
// ---------------------------------------------------------------------------

export interface MemoryFile {
  path: string;
  content: string;
}

const MEMORY_FILE_NAMES = ['MOGONG.md', 'AGENTS.md', 'CLAUDE.md'];
const MAX_MEMORY_TOTAL_CHARS = 60000;
const MAX_IMPORT_DEPTH = 5;

function pickMemoryFileInDir(dir: string): string | undefined {
  for (const name of MEMORY_FILE_NAMES) {
    const p = path.join(dir, name);
    try {
      if (fs.statSync(p).isFile()) return p;
    } catch {
      /* not exists */
    }
  }
  return undefined;
}

/** 展开记忆文件里的 @path 引用（围栏代码块内不处理；深度上限、防环） */
export function expandImports(
  filePath: string,
  text: string,
  opts: { depth?: number; seen?: Set<string> } = {},
): string {
  const depth = opts.depth ?? 0;
  const seen = opts.seen ?? new Set<string>();
  try {
    seen.add(fs.realpathSync(filePath));
  } catch {
    seen.add(path.resolve(filePath));
  }
  if (depth >= MAX_IMPORT_DEPTH) return text;

  const dir = path.dirname(filePath);
  const lines = text.split('\n');
  const out: string[] = [];
  let inFence = false;

  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      out.push(line);
      continue;
    }
    if (inFence) {
      out.push(line);
      continue;
    }
    out.push(line);
    const re = /(?:^|\s)@([A-Za-z0-9_./~-]+)/g;
    for (let m = re.exec(line); m !== null; m = re.exec(line)) {
      const ref = m[1]!;
      const target = ref.startsWith('~') ? path.join(os.homedir(), ref.slice(1)) : path.resolve(dir, ref);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(target);
      } catch {
        continue; // 不是存在的文件：保留原文本
      }
      if (!stat.isFile() || stat.size > 200_000) continue;
      let realTarget: string;
      try {
        realTarget = fs.realpathSync(target);
      } catch {
        realTarget = target;
      }
      if (seen.has(realTarget)) continue;
      let nested: string;
      try {
        nested = fs.readFileSync(target, 'utf8');
      } catch {
        continue;
      }
      const expanded = expandImports(target, nested, { depth: depth + 1, seen });
      out.push('', `<!-- 引入自 @${ref} -->`, expanded.trim(), '');
    }
  }
  return out.join('\n');
}

/**
 * 加载记忆文件：全局 ~/.mogong/MOGONG.md，随后从根目录到 cwd 每一级目录
 * 按 MOGONG.md → AGENTS.md → CLAUDE.md 取第一个存在的文件。
 */
export function loadMemoryFiles(cwd: string, homeDir: string = mogongHome()): MemoryFile[] {
  const files: MemoryFile[] = [];
  const seen = new Set<string>();

  const add = (file: string | undefined): void => {
    if (!file) return;
    let real: string;
    try {
      real = fs.realpathSync(file);
    } catch {
      return;
    }
    if (seen.has(real)) return;
    let content: string;
    try {
      content = fs.readFileSync(file, 'utf8');
    } catch {
      return;
    }
    const expanded = expandImports(file, content, { depth: 0, seen });
    files.push({ path: file, content: expanded.trim() });
  };

  add(pickMemoryFileInDir(homeDir));

  const chain: string[] = [];
  let cur = path.resolve(cwd);
  for (let i = 0; i < 100; i++) {
    chain.unshift(cur);
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  const homeResolved = path.resolve(homeDir);
  for (const dir of chain) {
    if (path.resolve(dir) === homeResolved) continue;
    add(pickMemoryFileInDir(dir));
  }

  // 项目级跨会话记忆（由 /remember 写入，位于 ~/.mogong/projects/<key>/MEMORY.md）
  const projectMemory = projectMemoryPath(cwd, homeDir);
  try {
    if (fs.statSync(projectMemory).isFile()) add(projectMemory);
  } catch {
    /* 不存在 */
  }

  let total = 0;
  const out: MemoryFile[] = [];
  for (const f of files) {
    if (total >= MAX_MEMORY_TOTAL_CHARS) break;
    let content = f.content;
    if (total + content.length > MAX_MEMORY_TOTAL_CHARS) {
      content = `${content.slice(0, MAX_MEMORY_TOTAL_CHARS - total)}\n…（记忆内容过长，已截断）`;
    }
    total += content.length;
    out.push({ path: f.path, content });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 系统提示
// ---------------------------------------------------------------------------

export interface SkillInfo {
  name: string;
  description: string;
  path: string;
  source: 'project' | 'user' | 'plugin';
}

/**
 * 加载 Skills 索引：插件 skills 目录 → ~/.mogong/skills → <cwd>/.mogong/skills，
 * 每个技能是 <dir>/<name>/SKILL.md（frontmatter 支持 name / description）；同名后者覆盖前者。
 */
export function loadSkillsIndex(cwd: string, homeDir: string = mogongHome()): SkillInfo[] {
  const dirs: Array<{ dir: string; source: SkillInfo['source'] }> = [
    ...pluginContributionDirs(cwd, 'skills', homeDir).map((dir) => ({ dir, source: 'plugin' as const })),
    { dir: path.join(homeDir, 'skills'), source: 'user' },
    { dir: path.join(cwd, '.mogong', 'skills'), source: 'project' },
  ];
  const map = new Map<string, SkillInfo>();
  for (const { dir, source } of dirs) {
    let entries: string[];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const entry of entries.sort()) {
      const skillFile = path.join(dir, entry, 'SKILL.md');
      let stat: fs.Stats;
      try {
        stat = fs.statSync(skillFile);
      } catch {
        continue;
      }
      if (!stat.isFile()) continue;
      try {
        const text = fs.readFileSync(skillFile, 'utf8');
        const { meta } = parseFrontmatter(text);
        const name = meta.name?.trim() ? meta.name.trim() : entry;
        map.set(name, { name, description: meta.description ?? '', path: skillFile, source });
      } catch {
        /* 跳过无法读取的技能文件 */
      }
    }
  }
  return [...map.values()];
}

export interface SystemPromptOptions {
  cwd: string;
  model: string;
  provider: string;
  memory?: MemoryFile[];
  skills?: SkillInfo[];
  extra?: string;
  date?: Date;
}

export function buildSystemPrompt(opts: SystemPromptOptions): string {
  const date = (opts.date ?? new Date()).toISOString().slice(0, 10);
  const sections: string[] = [];

  sections.push(
    [
      '你是墨工（Mogong），一个运行在用户终端里的 AI 编码 Agent。你可以读写文件、执行命令、搜索代码库，帮助用户完成软件工程任务。',
      '',
      `- 工作目录：${opts.cwd}`,
      `- 平台：${process.platform}`,
      `- 日期：${date}`,
      `- 模型：${opts.model}（provider: ${opts.provider}）`,
    ].join('\n'),
  );

  sections.push(
    [
      '# 行为准则',
      '- 回答与操作保持简洁、直接；能直接动手就不要长篇解释。',
      '- 引用代码位置时使用 `路径:行号` 形式。',
      '- 不要臆造文件、函数、接口或运行结果；不确定就先查看。',
      '- 修改已有文件前先用 Read 读取；局部修改用 Edit，新建文件或整体重写才用 Write。',
      '- 多步骤任务用 TodoWrite 维护待办，让用户看到进度。',
      '- 不要主动执行 git commit、git push 等提交操作，除非用户明确要求。',
      '- 完成后尽量验证改动（运行相关测试、构建或类型检查），如实汇报结果与未验证的部分。',
      '- 用户拒绝某个工具调用时，不要重复同一个调用，应调整方案或询问用户。',
    ].join('\n'),
  );

  sections.push(
    [
      '# 工具使用',
      '- 找文件用 Glob，搜内容用 Grep，读文件用 Read，改文件用 Edit/Write，执行命令用 Bash。',
      '- 工具调用可能被权限系统拒绝或要求用户批准；被拒绝时根据原因调整方案。',
      '- 工具返回错误（is_error）时先理解原因再修正；输入校验失败时按提示修正参数。',
      '- 工具输出可能被截断，注意其中的提示信息，必要时分段读取或缩小范围。',
      '- Task 工具会把任务交给拥有独立上下文的子代理，prompt 必须自包含（子代理看不到当前对话）。',
    ].join('\n'),
  );

  if (opts.extra && opts.extra.trim() !== '') sections.push(opts.extra.trim());

  if (opts.skills && opts.skills.length > 0) {
    const skillLines = opts.skills.map((s) => `- ${s.name}${s.description ? ` — ${s.description}` : ''} (${s.path})`);
    sections.push(
      `# Skills\n以下技能可用。当任务与某个技能的描述匹配时，先用 Read 读取对应的 SKILL.md，并按其中的说明执行：\n\n${skillLines.join('\n')}`,
    );
  }

  if (opts.memory && opts.memory.length > 0) {
    const memoryBlocks = opts.memory.map((m) => `## ${m.path}\n\n${m.content}`).join('\n\n');
    sections.push(
      `# 记忆文件\n以下是项目或全局的约定文件内容（可能来自多个目录），请遵循其中的指示：\n\n${memoryBlocks}`,
    );
  }

  return sections.join('\n\n');
}

export function buildSubagentSystemPrompt(opts: {
  cwd: string;
  type: 'general-purpose' | 'explore';
  model: string;
  provider: string;
}): string {
  const lines = [
    `你是墨工（Mogong）派发的子代理（类型：${opts.type}）。`,
    '',
    `- 工作目录：${opts.cwd}`,
    `- 平台：${process.platform}`,
    `- 模型：${opts.model}（provider: ${opts.provider}）`,
    '',
    '你的职责：完成交给你的子任务，并向主代理提交一份简洁、准确的最终报告。',
    '- 你看不到主对话历史，也不能向用户提问；信息不足时基于已有信息做合理判断并说明。',
    '- 不要臆造；引用代码位置用 `路径:行号`。',
    '- 最终回复就是你的报告，直接给出结论与关键依据，不要客套。',
  ];
  if (opts.type === 'explore') {
    lines.push('- 你是只读探索代理：只使用 Read、Glob、Grep、WebFetch 定位信息，不要尝试修改任何文件或执行命令。');
  } else {
    lines.push('- 你可以使用全部工具（除 Task 外）完成任务；修改文件前先用 Read 读取。');
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// micro-compact：清理较早的大块工具结果
// ---------------------------------------------------------------------------

export interface MicrocompactResult {
  messages: Message[];
  cleared: number;
}

export function microcompact(
  messages: Message[],
  opts: { keepRecent?: number; thresholdChars?: number } = {},
): MicrocompactResult {
  const keepRecent = opts.keepRecent ?? 4;
  const threshold = opts.thresholdChars ?? 1500;
  const cutoff = messages.length - keepRecent;
  let cleared = 0;
  const out = messages.map((m, i) => {
    if (i >= cutoff) return m;
    let changed = false;
    const content = m.content.map((b) => {
      if (b.type === 'tool_result' && b.content.length > threshold) {
        changed = true;
        cleared++;
        return {
          ...b,
          content: `[工具结果已清理以节省上下文，原大小 ${b.content.length} 字符]`,
        };
      }
      return b;
    });
    return changed ? { ...m, content } : m;
  });
  return { messages: out, cleared };
}
