import { t } from '../i18n.js';

/** 输入框最小编辑单元：普通字符，或折叠为占位符的粘贴文本 */
export type InputAtom = { kind: 'char'; ch: string } | { kind: 'paste'; id: number; text: string; label: string };

/** 终端 bracketed paste（DECSET 2004）标记；Ink 会剥掉数据块开头的 ESC，因此也接受去掉 ESC 的形式 */
export const BRACKETED_PASTE_START = '\x1b[200~';
export const BRACKETED_PASTE_END = '\x1b[201~';
/** 单行粘贴超过该字符数时同样折叠为占位符 */
export const PASTE_COLLAPSE_CHARS = 1000;

export function charAtom(ch: string): InputAtom {
  return { kind: 'char', ch };
}

export function charAtoms(text: string): InputAtom[] {
  return Array.from(text).map(charAtom);
}

/** 输入框显示文本：粘贴内容显示为占位符 */
export function atomsToDisplay(atoms: readonly InputAtom[]): string {
  return atoms.map((a) => (a.kind === 'char' ? a.ch : a.label)).join('');
}

/** 提交时展开：占位符还原为完整粘贴文本 */
export function atomsToText(atoms: readonly InputAtom[]): string {
  return atoms.map((a) => (a.kind === 'char' ? a.ch : a.text)).join('');
}

/** 统一换行符为 \n */
export function normalizePastedText(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

/** 粘贴文本末尾的换行不计入“额外行数” */
export function pasteExtraLines(text: string): number {
  const trimmed = text.replace(/\n+$/, '');
  return Math.max(0, trimmed.split('\n').length - 1);
}

/**
 * 快速输入时终端可能把“短文本 + Enter(\\r)”合并成一个数据块发来：
 * 若数据块只有单行文本并以 \\r 结尾，返回回车前的文本；否则返回 undefined（按多行粘贴处理）。
 */
export function trailingReturnText(input: string): string | undefined {
  if (!input.endsWith('\r')) return undefined;
  const text = input.slice(0, -1);
  if (/[\r\n]/.test(text)) return undefined;
  return text;
}

/** 多行或超长的粘贴折叠为占位符；短单行粘贴直接以普通字符插入 */
export function shouldCollapsePaste(text: string): boolean {
  return text.includes('\n') || Array.from(text).length > PASTE_COLLAPSE_CHARS;
}

/** 生成粘贴占位符 atom，如 `[Pasted text #1 +12 lines]` */
export function createPasteAtom(id: number, text: string): InputAtom {
  const extra = pasteExtraLines(text);
  const more = extra > 0 ? t('tui.pasteMoreLines', { n: extra }) : '';
  return { kind: 'paste', id, text, label: `[${t('tui.pasteText')} #${id}${more}]` };
}

export function isPasteStart(input: string): boolean {
  return input === BRACKETED_PASTE_START || input === '[200~';
}

export function isPasteEnd(input: string): boolean {
  return input === BRACKETED_PASTE_END || input === '[201~';
}

export interface PasteStreamState {
  active: boolean;
  buffer: string;
}

export type PasteStreamStep = { kind: 'start' } | { kind: 'chunk' } | { kind: 'end'; text: string } | { kind: 'pass' };

/**
 * 推进 bracketed paste 状态机：
 * - 未在粘贴中且收到开始标记 → start
 * - 粘贴中收到普通数据 → 累积到 buffer（chunk）
 * - 粘贴中收到结束标记 → end（带完整文本）
 * - 粘贴中收到控制键（如 Ctrl+C）→ 放弃本次粘贴并交回主处理器（pass）
 */
export function stepPasteStream(state: PasteStreamState, input: string, ctrl = false): PasteStreamStep {
  if (!state.active) {
    if (isPasteStart(input)) {
      state.active = true;
      state.buffer = '';
      return { kind: 'start' };
    }
    return { kind: 'pass' };
  }
  if (isPasteEnd(input)) {
    state.active = false;
    const text = state.buffer;
    state.buffer = '';
    return { kind: 'end', text };
  }
  if (ctrl) {
    state.active = false;
    state.buffer = '';
    return { kind: 'pass' };
  }
  state.buffer += input;
  return { kind: 'chunk' };
}
