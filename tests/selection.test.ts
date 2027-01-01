import { describe, expect, it } from 'vitest';
import {
  cellSlice,
  clearSelection,
  createSelectionState,
  finishSelection,
  getSelectedText,
  hasSelection,
  isCellSelected,
  normalizeSelection,
  selectionBounds,
  selectionIsEmpty,
  selectionSegments,
  selectionText,
  startSelection,
  stripAnsi,
  updateSelection,
} from '../src/ui/selection.js';

describe('文本选区与复制', () => {
  it('stripAnsi 去掉 CSI 颜色与 OSC 序列', () => {
    expect(stripAnsi('\x1b[36mhello\x1b[39m world')).toBe('hello world');
    expect(stripAnsi('\x1b]52;c;abc\x07tail')).toBe('tail');
  });

  it('cellSlice 按显示列截取（CJK 占 2 列）', () => {
    // 'a' 占列 0，'中' 占列 1-2，'b' 占列 3
    expect(cellSlice('a中b', 0, 1)).toEqual({ text: 'a', col: 0, width: 1 });
    expect(cellSlice('a中b', 1, 3)).toEqual({ text: '中', col: 1, width: 2 });
    expect(cellSlice('a中b', 0, 4)).toEqual({ text: 'a中b', col: 0, width: 4 });
    // 选区起点落在宽字符中间 → 包含整个宽字符，列号为其实际起始列
    expect(cellSlice('a中b', 2, 4)).toEqual({ text: '中b', col: 1, width: 3 });
    expect(cellSlice('abc', 2, 5)).toEqual({ text: 'c', col: 2, width: 1 });
    expect(cellSlice('abc', 5, 8)).toEqual({ text: '', col: 0, width: 0 });
  });

  it('normalizeSelection 按阅读顺序归一化，支持反向拖选', () => {
    expect(normalizeSelection({ anchor: { row: 1, col: 2 }, focus: { row: 3, col: 1 } })).toEqual({
      startRow: 1,
      startCol: 2,
      endRow: 3,
      endCol: 2,
    });
    expect(normalizeSelection({ anchor: { row: 3, col: 1 }, focus: { row: 1, col: 2 } })).toEqual({
      startRow: 1,
      startCol: 2,
      endRow: 3,
      endCol: 2,
    });
    expect(normalizeSelection({ anchor: { row: 2, col: 4 }, focus: { row: 2, col: 1 } })).toEqual({
      startRow: 2,
      startCol: 1,
      endRow: 2,
      endCol: 5,
    });
    expect(selectionIsEmpty({ anchor: { row: 2, col: 1 }, focus: { row: 2, col: 1 } })).toBe(true);
    expect(selectionIsEmpty({ anchor: { row: 2, col: 1 }, focus: { row: 2, col: 2 } })).toBe(false);
  });

  const lines = ['hello world', 'second line', 'third 中文行', 'fourth'];

  it('selectionText 提取多行文本，去掉行尾空白', () => {
    // 行 0 列 6..10："world"；行 1 整行；行 2 列 0..4（含端点）："third"
    const sel = {
      anchor: { row: 0, col: 6 },
      focus: { row: 2, col: 4 },
    };
    expect(selectionText(sel, (r) => lines[r])).toBe('world\nsecond line\nthird');
    // 反向拖选结果一致
    expect(selectionText({ anchor: sel.focus, focus: sel.anchor }, (r) => lines[r])).toBe('world\nsecond line\nthird');
    // 同一行局部（含中文宽字符："中" 位于列 6-7，"文" 位于列 8-9）
    const zh = { anchor: { row: 2, col: 6 }, focus: { row: 2, col: 8 } };
    expect(selectionText(zh, (r) => lines[r])).toBe('中文');
  });

  it('选区状态机：press/drag/release、单击不产生选区、bounds/单元格判断/取文本', () => {
    const state = createSelectionState();
    expect(hasSelection(state)).toBe(false);
    expect(selectionBounds(state)).toBeNull();
    expect(getSelectedText(state, (r) => lines[r])).toBe('');

    // 按下但不拖动（同一单元格的第一次移动被忽略）→ 松开后没有选区
    startSelection(state, 2, 1);
    expect(state).toMatchObject({ anchor: { row: 1, col: 2 }, focus: null, isDragging: true });
    updateSelection(state, 2, 1);
    expect(state.focus).toBeNull();
    finishSelection(state);
    expect(hasSelection(state)).toBe(false);
    expect(getSelectedText(state, (r) => lines[r])).toBe('');
    clearSelection(state);

    // 真实拖选：正向与反向
    startSelection(state, 6, 0);
    expect(state.isDragging).toBe(true);
    updateSelection(state, 4, 2);
    finishSelection(state);
    expect(hasSelection(state)).toBe(true);
    expect(state.isDragging).toBe(false);
    expect(selectionBounds(state)).toEqual({
      start: { row: 0, col: 6 },
      end: { row: 2, col: 4 },
    });
    expect(isCellSelected(state, 6, 0)).toBe(true);
    expect(isCellSelected(state, 5, 0)).toBe(false);
    expect(isCellSelected(state, 4, 2)).toBe(true);
    expect(isCellSelected(state, 5, 2)).toBe(false);
    expect(getSelectedText(state, (r) => lines[r])).toBe('world\nsecond line\nthird');

    // 反向拖选 bounds 归一化，文本一致
    startSelection(state, 4, 2);
    updateSelection(state, 6, 0);
    finishSelection(state);
    expect(selectionBounds(state)?.start).toEqual({ row: 0, col: 6 });
    expect(getSelectedText(state, (r) => lines[r])).toBe('world\nsecond line\nthird');

    clearSelection(state);
    expect(hasSelection(state)).toBe(false);
    expect(state).toMatchObject({ anchor: null, focus: null, isDragging: false });
  });

  it('selectionSegments 只产出可见窗口内、相对视口顶部的片段', () => {
    const sel = { anchor: { row: 1, col: 0 }, focus: { row: 3, col: 1 } };
    // 可见窗口为行 2..3（visibleTop=2, viewportRows=2）
    const segs = selectionSegments(sel, (r) => lines[r], 2, 2, 20);
    expect(segs).toEqual([
      { row: 0, col: 0, text: 'third 中文行' },
      { row: 1, col: 0, text: 'fo' },
    ]);
    // 选区完全在可见窗口之外
    expect(selectionSegments(sel, (r) => lines[r], 0, 1, 20)).toEqual([]);
    // 越界行返回 undefined 时跳过
    expect(selectionSegments(sel, () => undefined, 0, 10, 20)).toEqual([]);
  });
});
