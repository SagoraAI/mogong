import stringWidth from 'string-width';
import { t } from '../i18n.js';
import { expandHint } from './keybindings/index.js';
import { wrapLines } from './layout.js';
import type { SummaryItem, TranscriptItem } from './types/message.js';

export function truncate(s: string, max: number): string {
  const chars = Array.from(s);
  if (chars.length <= max) return s;
  return `${chars.slice(0, Math.max(0, max - 1)).join('')}…`;
}

export function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/** 按终端显示宽度截断文本（不追加省略号，总宽度 ≤ maxWidth） */
export function cutToWidth(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return '';
  if (stringWidth(text) <= maxWidth) return text;
  let out = '';
  let width = 0;
  for (const ch of text) {
    const w = stringWidth(ch);
    if (width + w > maxWidth) break;
    out += ch;
    width += w;
  }
  return out;
}

/** 按终端显示宽度截断，超宽时以 `…` 结尾（总宽度 ≤ maxWidth） */
export function truncateToWidth(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return '';
  if (stringWidth(text) <= maxWidth) return text;
  return `${cutToWidth(text, Math.max(0, maxWidth - 1))}…`;
}

/**
 * 清理 Bash 工具结果的内部格式（`Exit code: 0` / `stdout:` / `stderr:` 标签），
 * 只保留真实输出供 TUI 展示：成功时省略 `Exit code: 0` 与 `stdout:` 标签，
 * 失败时保留 `Exit code: N` 行，stderr 直接接在输出后。
 */
export function cleanToolOutput(name: string, content: string): string {
  if (name !== 'Bash') return content;
  const lines = content.split('\n');
  const exitIdx = lines.findIndex((l) => l.startsWith('Exit code: '));
  if (exitIdx === -1) return content;
  const before = lines.slice(0, exitIdx).filter((l) => l.trim().length > 0);
  const exitLine = lines[exitIdx]!;
  const stdout: string[] = [];
  const stderr: string[] = [];
  let section: 'stdout' | 'stderr' = 'stdout';
  for (const line of lines.slice(exitIdx + 1)) {
    if (line === 'stdout:') {
      section = 'stdout';
      continue;
    }
    if (line === 'stderr:') {
      section = 'stderr';
      continue;
    }
    if (line === '(无输出)' || line === t('tui.noOutput')) continue;
    (section === 'stderr' ? stderr : stdout).push(line);
  }
  const trimTrailing = (arr: string[]): string[] => {
    const out = [...arr];
    while (out.length > 0 && out[out.length - 1] === '') out.pop();
    return out;
  };
  const outLines = [...before];
  if (!exitLine.startsWith('Exit code: 0')) outLines.push(exitLine);
  outLines.push(...trimTrailing(stdout), ...trimTrailing(stderr));
  return outLines.length > 0 ? outLines.join('\n') : t('tui.noOutput');
}

/** 工具结果的紧凑预览：最多 3 行，每行 ≤120 字符 */
export function resultPreview(content: string, maxLines = 3): string[] {
  const lines = content
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);
  const picked = lines.slice(0, maxLines).map((l) => truncate(l, 120));
  if (lines.length > maxLines) picked.push(t('tui.moreLines', { n: lines.length }));
  return picked.length > 0 ? picked : [t('tui.noOutput')];
}

export interface ToolOutputParts {
  /** 折叠态的紧凑预览（可能带 `…（共 N 行）` 行） */
  preview: string[];
  /** 展开态的完整输出（逐行 trimEnd，空输出为 `(无输出)`） */
  full: string[];
  /** 预览是否丢失了内容（超过 3 行或单行超过 120 字符） */
  truncated: boolean;
}

/** 拆分工具完整输出：折叠预览 + 展开全文 + 是否被截断 */
export function toolOutputParts(output: string): ToolOutputParts {
  const full = output.split('\n').map((l) => l.trimEnd());
  while (full.length > 1 && full[full.length - 1] === '') full.pop();
  const fullLines = full.some((l) => l.trim().length > 0) ? full : [t('tui.noOutput')];
  const preview = resultPreview(output);
  const truncated = fullLines.length !== preview.length || fullLines.some((l, i) => l !== preview[i]);
  return { preview, full: fullLines, truncated };
}

/** 工具结果的展示行：折叠态最多 3 行并带 `(ctrl+o 展开)` 提示，展开态为完整输出 */
export function toolDisplayLines(output: string, expanded: boolean): string[] {
  const parts = toolOutputParts(output);
  if (expanded || !parts.truncated) return expanded ? parts.full : parts.preview;
  const lines = [...parts.preview];
  lines[lines.length - 1] = `${lines[lines.length - 1]} ${expandHint()}`;
  return lines;
}

export function toolExpandable(output: string): boolean {
  return toolOutputParts(output).truncated;
}

/** 思考文本折叠时单行展示的最大字符数 */
export const THINKING_TRUNCATE_CHARS = 160;

/** 思考是否会被折叠（按终端列宽判断，不传列宽时退化为 160 字符上限） */
export function thinkingExpandable(thinking: string | undefined, columns?: number): boolean {
  if (!thinking) return false;
  const one = oneLine(thinking);
  if (columns === undefined) return Array.from(one).length > THINKING_TRUNCATE_CHARS;
  return stringWidth(`✻ ${t('tui.thinking')}${one}`) > columns;
}

/**
 * 思考行：折叠态保证只占一行——超出终端宽度时按显示宽度截断并追加 `(ctrl+o 展开)` 提示
 * （等价英文文案为 `… (ctrl+o to expand)`）；展开态显示完整思考文本。
 */
export function thinkingLine(thinking: string, expanded: boolean, columns?: number): string {
  const prefix = `✻ ${t('tui.thinking')}`;
  if (expanded) return `${prefix}${thinking}`;
  const one = oneLine(thinking);
  const hint = ` ${expandHint()}`;
  if (columns !== undefined) {
    const full = `${prefix}${one}`;
    if (stringWidth(full) <= columns) return full;
    const avail = Math.max(1, columns - stringWidth(prefix) - stringWidth(hint));
    return `${prefix}${truncateToWidth(one, avail)}${hint}`;
  }
  const truncated = Array.from(one).length > THINKING_TRUNCATE_CHARS;
  return `${prefix}${truncate(one, THINKING_TRUNCATE_CHARS)}${truncated ? hint : ''}`;
}

/**
 * 判断点击转录项的某一行（item 内相对行号，0 为 marginTop 空行）是否应展开/收起该项：
 * 工具项任意内容行可点击；助手消息仅截断的思考行（含展开后的多行）可点击。
 */
export function clickTogglesExpansion(
  item: TranscriptItem,
  localRow: number,
  columns: number,
  expanded: boolean,
): boolean {
  if (localRow < 1) return false;
  if (item.kind === 'tool') return toolExpandable(item.output);
  if (item.kind === 'assistant' && thinkingExpandable(item.thinking, columns)) {
    const rows = wrapLines(thinkingLine(item.thinking!, expanded, columns), columns);
    return localRow < 1 + rows;
  }
  return false;
}

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * 回合活动行文本（无样式，固定英文文案）：
 * `  Thought for 2m 55s, ran 1 shell command`；失败追加 ` · 1 failed`。
 */
export function summaryText(item: SummaryItem): string {
  const clauses: string[] = [];
  if (item.thoughtMs > 0) {
    clauses.push(`Thought for ${formatElapsedSeconds(Math.max(1000, item.thoughtMs))}`);
  }
  if (item.edits > 0) clauses.push(`edited ${count(item.edits, 'file', 'files')}`);
  if (item.searches > 0) clauses.push(`searched for ${count(item.searches, 'pattern', 'patterns')}`);
  if (item.reads > 0) clauses.push(`read ${count(item.reads, 'file', 'files')}`);
  if (item.directories > 0) {
    clauses.push(`listed ${count(item.directories, 'directory', 'directories')}`);
  }
  if (item.tools > 0) clauses.push(`called ${count(item.tools, 'tool', 'tools')}`);
  if (item.shellCommands > 0) {
    clauses.push(`ran ${count(item.shellCommands, 'shell command', 'shell commands')}`);
  }
  const failed = item.failed > 0 ? ` · ${item.failed} failed` : '';
  return `  ${clauses.join(', ')}${failed}`;
}

/** 回合完成动词表 */
export const TURN_COMPLETION_VERBS = [
  'Baked',
  'Brewed',
  'Churned',
  'Cogitated',
  'Cooked',
  'Crunched',
  'Sautéed',
  'Worked',
] as const;

/** 用 FNV-1a 32 位哈希按种子稳定选取完成动词 */
export function completionVerbFor(seed: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return TURN_COMPLETION_VERBS[(hash >>> 0) % TURN_COMPLETION_VERBS.length]!;
}

/** 完成时间格式 `H:MM`（24 小时制，小时不补零，如 `done 7:41`） */
export function formatDoneTime(timestamp: number): string {
  const d = new Date(timestamp);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 回合完成行文本：`✻ Cogitated for 5m 50s · done 7:41` */
export function completionText(item: Extract<TranscriptItem, { kind: 'completion' }>): string {
  return `✻ ${item.verb} for ${formatElapsedSeconds(item.durationMs)} · done ${formatDoneTime(item.doneAt)}`;
}

/** 后台命令完成通知文本：`Background command "desc" completed (exit code 0)` */
export function backgroundText(item: Extract<TranscriptItem, { kind: 'background' }>): string {
  if (item.status === 'completed') {
    return `Background command "${item.description}" completed (exit code ${item.exitCode ?? 0})`;
  }
  if (item.exitCode === null) return `Background command "${item.description}" failed`;
  return `Background command "${item.description}" failed with exit code ${item.exitCode}`;
}

function makeSummary(work: readonly TranscriptItem[], active: boolean): SummaryItem | null {
  const acc = {
    thoughtMs: 0,
    edits: 0,
    searches: 0,
    reads: 0,
    directories: 0,
    tools: 0,
    shellCommands: 0,
    failed: 0,
  };
  let lastId = 0;
  for (const item of work) {
    if (item.kind === 'assistant') {
      acc.thoughtMs += item.thinkingMs ?? 0;
      lastId = item.id;
    } else if (item.kind === 'tool') {
      lastId = item.id;
      switch (item.name) {
        case 'Read':
          acc.reads += 1;
          break;
        case 'Grep':
          acc.searches += 1;
          break;
        case 'Glob':
          acc.directories += 1;
          break;
        case 'Edit':
        case 'Write':
          acc.edits += 1;
          break;
        case 'Bash':
          acc.shellCommands += 1;
          break;
        default:
          acc.tools += 1;
          break;
      }
      if (item.status === 'error') acc.failed += 1;
    }
  }
  if (lastId === 0) return null;
  return { id: -lastId, kind: 'summary', ...acc, active };
}

/**
 * 生成转录区实际展示的条目（折叠式会话显示）：
 * - 展开模式（Ctrl+O / expandAll）：原样显示所有明细条目；
 * - 折叠模式（默认）：把连续的工具调用与仅含思考的助手消息合并为一行回合摘要
 *   （如 `Thought for 6m 58s, searched for 7 patterns, ran 50 shell commands · 1 failed`），
 *   正文消息仍照常显示（折叠模式下隐藏其思考部分，思考只计入摘要）。
 */
export function buildDisplayItems(
  items: readonly TranscriptItem[],
  expanded: boolean,
  busy: boolean,
): TranscriptItem[] {
  if (expanded) return [...items];
  let lastUserIdx = -1;
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i]!.kind === 'user') {
      lastUserIdx = i;
      break;
    }
  }
  const out: TranscriptItem[] = [];
  let work: TranscriptItem[] = [];
  let workStart = -1;
  const flush = (): void => {
    if (work.length === 0) return;
    const summary = makeSummary(work, busy && workStart > lastUserIdx);
    if (summary) out.push(summary);
    work = [];
    workStart = -1;
  };
  const addWork = (item: TranscriptItem, idx: number): void => {
    if (work.length === 0) workStart = idx;
    work.push(item);
  };
  // 同一回合内，后面还有工具调用/思考的助手正文属于中间过程文字：折叠视图隐藏且不打断摘要
  const hasLaterWorkInTurn = (idx: number): boolean => {
    for (let j = idx + 1; j < items.length; j++) {
      const next = items[j]!;
      if (next.kind === 'user') return false;
      if (next.kind === 'tool') return true;
      if (next.kind === 'assistant' && next.thinking) return true;
    }
    return false;
  };
  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx]!;
    if (item.kind === 'tool') {
      addWork(item, idx);
      continue;
    }
    if (item.kind === 'assistant') {
      if (item.thinking) {
        addWork(
          { id: item.id, kind: 'assistant', text: '', thinking: item.thinking, thinkingMs: item.thinkingMs },
          idx,
        );
      }
      if (item.text) {
        if (hasLaterWorkInTurn(idx)) continue;
        flush();
        out.push({ id: item.id, kind: 'assistant', text: item.text });
      }
      continue;
    }
    flush();
    out.push(item);
  }
  flush();
  return out;
}

export function formatElapsedSeconds(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 60) return `${total}s`;
  return `${Math.floor(total / 60)}m ${total % 60}s`;
}
