/** 输入框最小编辑单元：普通字符，或折叠为占位符的粘贴文本 */
export type InputAtom = { kind: 'char'; ch: string } | { kind: 'paste'; id: number; text: string; label: string };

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

export * from './inputPaste.js';
