import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../src/i18n.js';
import {
  atomsToDisplay,
  atomsToText,
  charAtoms,
  createPasteAtom,
  isPasteEnd,
  isPasteStart,
  normalizePastedText,
  PASTE_COLLAPSE_CHARS,
  pasteExtraLines,
  shouldCollapsePaste,
  stepPasteStream,
  trailingReturnText,
} from '../src/ui/input-buffer.js';

afterEach(() => {
  setLocale('zh');
});

describe('输入框粘贴与占位符', () => {
  it('atoms 显示用占位符、提交时展开为完整文本', () => {
    const pasted = 'line1\nline2\nline3';
    const atoms = [...charAtoms('看下 '), createPasteAtom(1, pasted), ...charAtoms(' 谢谢')];
    expect(atomsToDisplay(atoms)).toBe('看下 [粘贴文本 #1 +2 行] 谢谢');
    expect(atomsToText(atoms)).toBe(`看下 ${pasted} 谢谢`);
  });

  it('占位符文案随语言切换，单行不带行数', () => {
    expect(createPasteAtom(2, 'a\nb').label).toBe('[粘贴文本 #2 +1 行]');
    expect(createPasteAtom(2, 'x'.repeat(PASTE_COLLAPSE_CHARS + 1)).label).toBe('[粘贴文本 #2]');
    setLocale('en');
    expect(createPasteAtom(1, 'a\nb\nc').label).toBe('[Pasted text #1 +2 lines]');
    expect(createPasteAtom(1, 'a\nb\n').label).toBe('[Pasted text #1 +1 lines]');
  });

  it('行数统计忽略末尾换行；多行或超长才折叠', () => {
    expect(pasteExtraLines('a')).toBe(0);
    expect(pasteExtraLines('a\n')).toBe(0);
    expect(pasteExtraLines('a\nb')).toBe(1);
    expect(pasteExtraLines('a\nb\n\n')).toBe(1);
    expect(shouldCollapsePaste('hello')).toBe(false);
    expect(shouldCollapsePaste('hello\nworld')).toBe(true);
    expect(shouldCollapsePaste('x'.repeat(PASTE_COLLAPSE_CHARS))).toBe(false);
    expect(shouldCollapsePaste('x'.repeat(PASTE_COLLAPSE_CHARS + 1))).toBe(true);
  });

  it('换行符归一化为 \\n', () => {
    expect(normalizePastedText('a\r\nb\rc')).toBe('a\nb\nc');
  });

  it('trailingReturnText 区分“文本+回车”与多行粘贴', () => {
    expect(trailingReturnText('m1\r')).toBe('m1');
    expect(trailingReturnText('中文\r')).toBe('中文');
    expect(trailingReturnText('\r')).toBe('');
    expect(trailingReturnText('m1')).toBeUndefined();
    expect(trailingReturnText('line1\r\nline2')).toBeUndefined();
    expect(trailingReturnText('line1\nline2\r')).toBeUndefined();
    expect(trailingReturnText('a\rb\r')).toBeUndefined();
  });

  it('bracketed paste 状态机：开始/分块/结束，以及 Ctrl+C 取消', () => {
    const state = { active: false, buffer: '' };
    expect(isPasteStart('[200~')).toBe(true);
    expect(isPasteStart('\x1b[200~')).toBe(true);
    expect(isPasteEnd('[201~')).toBe(true);
    expect(stepPasteStream(state, 'a')).toEqual({ kind: 'pass' });
    expect(stepPasteStream(state, '[200~')).toEqual({ kind: 'start' });
    expect(state.active).toBe(true);
    expect(stepPasteStream(state, 'line1\r\n')).toEqual({ kind: 'chunk' });
    expect(stepPasteStream(state, 'line2')).toEqual({ kind: 'chunk' });
    expect(stepPasteStream(state, '[201~')).toEqual({ kind: 'end', text: 'line1\r\nline2' });
    expect(state).toEqual({ active: false, buffer: '' });

    // Ctrl+C 粘贴中：放弃本次粘贴并把事件交回主处理器
    expect(stepPasteStream(state, '[200~')).toEqual({ kind: 'start' });
    stepPasteStream(state, 'partial');
    expect(stepPasteStream(state, 'c', true)).toEqual({ kind: 'pass' });
    expect(state).toEqual({ active: false, buffer: '' });
  });
});
