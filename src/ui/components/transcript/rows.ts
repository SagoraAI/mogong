import stringWidth from 'string-width';
import { t } from '../../../i18n.js';
import { hasMarkdownSyntax, markdownPlainLines } from '../../../utils/markdown.js';
import { runInBackgroundHint } from '../../keybindings/index.js';
import { wrapLines, wrapToLines } from '../../layout.js';
import {
  backgroundText,
  completionText,
  formatDuration,
  formatElapsedSeconds,
  oneLine,
  summaryText,
  thinkingLine,
  toolDisplayLines,
  truncate,
} from '../../message-format.js';
import type { ApprovalState, LiveState, ModelPickerState, TranscriptItem } from '../../types/message.js';
import { modelOptionText } from '../ModelPicker.js';
import { LOGO_ART } from '../messages/BannerMessage.js';
import type { StatusBarProps } from '../StatusBar.js';
import { liveBashCommandLines, liveToolElapsed } from '../shell/bashLive.js';

// ---- 终端行高估算 ----
// Ink 的非全屏渲染会在动态区域末尾附带一个换行，输入区要钉在终端底部，需要按当前
// 终端尺寸为静态记录和动态区域分别算出行数，再在中间填充空白行（spacer）。
const LOGO_LINES = LOGO_ART.split('\n');
const LOGO_WIDTH = Math.max(...LOGO_LINES.map((line) => stringWidth(line)));

/**
 * 与 ItemView 渲染结果逐行对应的纯文本（用于文本选区高亮/复制）。
 * 行数与换行规则必须与 ItemView / itemRows 保持一致。
 */
export function itemPlainLines(item: TranscriptItem, columns: number, expanded = false): string[] {
  switch (item.kind) {
    case 'banner': {
      const rightWidth = Math.max(1, columns - LOGO_WIDTH - 2);
      const rightLines = [
        ...wrapToLines(`墨工 Mogong v${item.version}`, rightWidth),
        ...wrapToLines(`${item.provider}/${item.model} · ${item.billing}`, rightWidth),
        ...wrapToLines(item.cwd, rightWidth),
      ];
      const lines = [''];
      const total = Math.max(LOGO_LINES.length, rightLines.length);
      // ItemView 的 flex 行使用 alignItems="center"：右侧文字高于 3 行时 logo 垂直居中（Yoga 半行向上取整）
      const logoOffset = Math.ceil((rightLines.length - LOGO_LINES.length) / 2);
      for (let i = 0; i < total; i++) {
        const logoIdx = i - logoOffset;
        const logoLine = logoIdx >= 0 && logoIdx < LOGO_LINES.length ? LOGO_LINES[logoIdx]! : '';
        const left = `${logoLine.padEnd(LOGO_WIDTH)}  `;
        lines.push(`${left}${rightLines[i] ?? ''}`.trimEnd());
      }
      return lines;
    }
    case 'user':
      return ['', ...wrapToLines(`❯ ${item.text}`, columns)];
    case 'assistant': {
      const lines = [''];
      if (item.thinking) {
        lines.push(...wrapToLines(thinkingLine(item.thinking, expanded, columns), columns));
      }
      if (item.text) {
        if (hasMarkdownSyntax(item.text)) lines.push(...markdownPlainLines(item.text, columns));
        else lines.push(...wrapToLines(item.text, columns));
      }
      return lines;
    }
    case 'summary':
      return ['', ...wrapToLines(summaryText(item), columns)];
    case 'background':
      return ['', ...wrapToLines(backgroundText(item), columns)];
    case 'completion':
      return ['', ...wrapToLines(completionText(item), columns)];
    case 'tool': {
      let title = item.description ? `● ${item.description}` : `● ${item.name}(${item.summary})`;
      if (item.durationMs > 0) title += ` · ${formatDuration(item.durationMs)}`;
      if (item.status === 'denied') title += ` · ${t('tui.denied')}`;
      const lines = ['', ...wrapToLines(title, columns)];
      for (const [i, line] of toolDisplayLines(item.output, expanded).entries()) {
        lines.push(...wrapToLines(`${i === 0 ? '  ⎿  ' : '     '}${line}`, columns));
      }
      return lines;
    }
    case 'todos': {
      const lines = [''];
      for (const todo of item.todos) {
        const icon = todo.status === 'completed' ? '☑' : todo.status === 'in_progress' ? '◐' : '☐';
        const active = todo.status === 'in_progress' && todo.activeForm ? `（${todo.activeForm}）` : '';
        lines.push(...wrapToLines(`${icon} ${todo.content}${active}`, columns));
      }
      return lines;
    }
    case 'system': {
      const prefix = item.level === 'error' ? '✖' : item.level === 'warn' ? '⚠' : 'ℹ';
      return ['', ...wrapToLines(`${prefix} ${item.text}`, columns)];
    }
  }
}

export function itemRows(item: TranscriptItem, columns: number, expanded = false): number {
  return itemPlainLines(item, columns, expanded).length;
}

export function liveRows(
  live: LiveState,
  _spinnerFrame: number,
  columns: number,
  now?: number,
  showThinking = true,
): number {
  if (!live.tool && !live.assistantText && !(showThinking && live.thinking)) return 0;
  let rows = 1;
  if (live.tool) {
    const elapsed = liveToolElapsed(live.tool, now);
    const elapsedSuffix = elapsed !== undefined && elapsed >= 1000 ? ` · ${formatElapsedSeconds(elapsed)}` : '';
    const title = live.tool.description ?? `${live.tool.name}(${live.tool.summary})`;
    rows += wrapLines(`● ${title}${elapsedSuffix}`, columns);
    if (live.tool.name === 'Bash' && live.tool.description && live.tool.command) {
      rows += liveBashCommandLines(live.tool.command, columns, elapsed).length;
    }
    if (live.tool.name === 'Bash') {
      rows += wrapLines(`     ${runInBackgroundHint()}`, columns);
    }
  }
  if (showThinking && live.thinking) {
    rows += wrapLines(`✻ ${truncate(oneLine(live.thinking), 240)}`, columns);
  }
  if (live.assistantText) {
    rows += hasMarkdownSyntax(live.assistantText)
      ? markdownPlainLines(live.assistantText, columns).length
      : wrapLines(live.assistantText, columns);
  }
  return rows;
}

export function approvalRows(state: ApprovalState | null, columns: number): number {
  if (!state) return 0;
  const inner = Math.max(1, columns - 4);
  let rows = 1 + 2; // marginTop + 上下边框
  rows += wrapLines(t('tui.approvalTitle', { tool: state.toolName }), inner);
  rows += wrapLines(state.summary, inner);
  if (state.reason) rows += wrapLines(state.reason, inner);
  rows += wrapLines(t('tui.approvalHint'), inner);
  return rows;
}

export function pickerRows(state: ModelPickerState | null, columns: number): number {
  if (!state) return 0;
  const inner = Math.max(1, columns - 4);
  let rows = 1 + 2; // marginTop + 上下边框
  rows += wrapLines(t('tui.modelPickerTitle'), inner);
  for (const opt of state.options) {
    rows += wrapLines(`  ${modelOptionText(opt)}`, inner);
  }
  rows += wrapLines(t('tui.modelPickerHint'), inner);
  return rows;
}

export function statusRows(_props: StatusBarProps, _columns: number): number {
  // marginTop + 单行（超宽时两端文字截断，不换行）
  return 2;
}
