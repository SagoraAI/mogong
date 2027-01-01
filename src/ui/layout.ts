import stringWidth from 'string-width';
import wrapAnsi from 'wrap-ansi';

const PROMPT_WIDTH = stringWidth('❯ ');

/** 与 Ink Text 自动换行（trim:false, hard:true）一致的行数 */
export function wrapLines(text: string, width: number): number {
  return wrapAnsi(text, Math.max(1, width), { trim: false, hard: true }).split('\n').length;
}

export function inputRows(display: string, columns: number): number {
  return wrapLines(display, columns - PROMPT_WIDTH);
}

export function wrapToLines(text: string, width: number): string[] {
  return wrapAnsi(text, Math.max(1, width), { trim: false, hard: true }).split('\n');
}
