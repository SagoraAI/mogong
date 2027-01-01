import stringWidth from 'string-width';
import { cutToWidth, formatElapsedSeconds, truncateToWidth } from '../../message-format.js';
import type { LiveState } from '../../types/message.js';

export const BASH_PREVIEW_MAX_LINES = 5;

/**
 * 运行中 Bash 的命令预览行（含前缀）：首行 `  ⎿  $ cmd`，续行缩进 5 列（`     `），
 * 运行中展示约定；命令超过 5 行或超宽时按列宽截断，并在末行追加
 * `… (已用时)`。
 */
export function liveBashCommandLines(command: string, columns: number, elapsedMs?: number): string[] {
  const raw = command.split('\n');
  const hidden = raw.length > BASH_PREVIEW_MAX_LINES;
  const shown = raw.slice(0, BASH_PREVIEW_MAX_LINES);
  const elapsedLabel = elapsedMs !== undefined && elapsedMs >= 1000 ? formatElapsedSeconds(elapsedMs) : undefined;
  return shown.map((text, i) => {
    const prefix = i === 0 ? '  ⎿  $ ' : '     ';
    const avail = Math.max(1, columns - stringWidth(prefix));
    let line = text.trimEnd();
    const last = i === shown.length - 1;
    if (last && hidden) {
      const suffix = `…${elapsedLabel ? ` (${elapsedLabel})` : ''}`;
      const room = Math.max(1, avail - stringWidth(suffix));
      line = `${cutToWidth(line, room)}${suffix}`;
    } else if (stringWidth(line) > avail) {
      line = truncateToWidth(line, avail);
    }
    return `${prefix}${line}`;
  });
}
export function liveToolElapsed(tool: LiveState['tool'], now?: number): number | undefined {
  if (!tool || tool.startedAt === undefined || now === undefined) return undefined;
  return Math.max(0, now - tool.startedAt);
}
