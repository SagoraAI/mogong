import stringWidth from 'string-width';

/** 转录坐标：row 为绝对显示行（0-based），col 为显示列（0-based，CJK 宽字符占 2 列） */
export interface SelectionPos {
  row: number;
  col: number;
}

/** 兼容别名（Point 是 SelectionPos 的别名） */
export type Point = SelectionPos;

/** 归一化选区输入（无状态快照） */
export interface Selection {
  anchor: SelectionPos;
  focus: SelectionPos;
}

/**
 * 选区状态机（SelectionState）：
 * 保存 anchor（按下位置）+ focus（当前拖动位置）+ isDragging（按下到松开之间）。
 * click-release 不拖动时 focus 保持 null，hasSelection() 为 false，不会误复制一个单元格。
 */
export interface SelectionState {
  anchor: Point | null;
  focus: Point | null;
  isDragging: boolean;
}

export function createSelectionState(): SelectionState {
  return { anchor: null, focus: null, isDragging: false };
}

/** 鼠标按下：记录 anchor，清空 focus 并进入拖动状态 */
export function startSelection(s: SelectionState, col: number, row: number): void {
  s.anchor = { row, col };
  s.focus = null;
  s.isDragging = true;
}

/** 拖动更新 focus；未按下时忽略，首次移动仍在 anchor 同一单元格时也忽略（避免单击变选区） */
export function updateSelection(s: SelectionState, col: number, row: number): void {
  if (!s.isDragging) return;
  if (!s.focus && s.anchor && s.anchor.col === col && s.anchor.row === row) return;
  s.focus = { row, col };
}

/** 鼠标松开：退出拖动状态但保留 anchor/focus，让高亮与复制继续可用 */
export function finishSelection(s: SelectionState): void {
  s.isDragging = false;
}

export function clearSelection(s: SelectionState): void {
  s.anchor = null;
  s.focus = null;
  s.isDragging = false;
}

export function hasSelection(s: SelectionState): boolean {
  return s.anchor !== null && s.focus !== null;
}

function comparePoints(a: Point, b: Point): number {
  if (a.row !== b.row) return a.row - b.row;
  return a.col - b.col;
}

/** 归一化后的选区边界（start 在阅读顺序前，end 在阅读顺序后；均为闭区间单元格坐标） */
export function selectionBounds(s: SelectionState): { start: Point; end: Point } | null {
  if (!s.anchor || !s.focus) return null;
  return comparePoints(s.anchor, s.focus) <= 0 ? { start: s.anchor, end: s.focus } : { start: s.focus, end: s.anchor };
}

/** 某单元格是否在选区内（闭区间；供高亮层使用） */
export function isCellSelected(s: SelectionState, col: number, row: number): boolean {
  const bounds = selectionBounds(s);
  if (!bounds) return false;
  const { start, end } = bounds;
  if (row < start.row || row > end.row) return false;
  if (row === start.row && col < start.col) return false;
  if (row === end.row && col > end.col) return false;
  return true;
}

/** 归一化后的旧式选区区间（endCol 为开区间：最后一个被选中的单元格 +1） */
export interface SelectionSpan {
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
}

export interface CellSlice {
  text: string;
  /** 首个被截取字符所在的显示列 */
  col: number;
  width: number;
}

export interface SelectionSegment {
  /** 相对视口顶部的行偏移 */
  row: number;
  col: number;
  text: string;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: 匹配终端 ANSI 转义序列（CSI / OSC）
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

/** 去掉 ANSI 控制序列，得到纯文本 */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '');
}

export function normalizeSelection(sel: Selection): SelectionSpan {
  const bounds = selectionBounds({ anchor: sel.anchor, focus: sel.focus, isDragging: false });
  const start = bounds ? bounds.start : sel.anchor;
  const end = bounds ? bounds.end : sel.focus;
  return { startRow: start.row, startCol: start.col, endRow: end.row, endCol: end.col + 1 };
}

/** 只按下鼠标未拖动（单个单元格）视为空选区，不复制 */
export function selectionIsEmpty(sel: Selection): boolean {
  return sel.anchor.row === sel.focus.row && sel.anchor.col === sel.focus.col;
}

/** 按终端显示列（CJK 宽字符占 2 列）截取 [startCol, endCol) 区间文本 */
export function cellSlice(line: string, startCol: number, endCol: number): CellSlice {
  let col = 0;
  let out = '';
  let outCol = -1;
  let outWidth = 0;
  for (const ch of Array.from(line)) {
    const w = stringWidth(ch);
    if (w <= 0) {
      if (outCol >= 0) out += ch;
      continue;
    }
    const end = col + w;
    if (end > startCol && col < endCol) {
      if (outCol === -1) outCol = col;
      out += ch;
      outWidth += w;
    }
    col = end;
    if (col >= endCol && outCol !== -1) break;
  }
  if (outCol === -1) return { text: '', col: 0, width: 0 };
  return { text: out, col: outCol, width: outWidth };
}

/**
 * 提取选区文本（输入为行文本提供器而非屏幕缓冲）。
 * 逐行按显示列区间截取并去掉行尾空白，用 \n 连接。
 */
export function getSelectedText(s: SelectionState, lineAt: (row: number) => string | undefined): string {
  const bounds = selectionBounds(s);
  if (!bounds) return '';
  const { start, end } = bounds;
  const lines: string[] = [];
  for (let row = start.row; row <= end.row; row++) {
    const line = lineAt(row) ?? '';
    const startCol = row === start.row ? start.col : 0;
    const endCol = row === end.row ? end.col + 1 : Number.MAX_SAFE_INTEGER;
    lines.push(cellSlice(line, startCol, endCol).text.replace(/\s+$/, ''));
  }
  return lines.join('\n');
}

/**
 * 计算可见视口内被选中的片段（row 为相对视口顶部的行偏移），用于高亮覆盖层。
 * lineAt(row) 返回该转录行的纯文本，越界返回 undefined。
 */
export function selectionSegments(
  sel: Selection,
  lineAt: (row: number) => string | undefined,
  visibleTop: number,
  viewportRows: number,
  columns: number,
): SelectionSegment[] {
  const span = normalizeSelection(sel);
  const segments: SelectionSegment[] = [];
  const firstVisible = Math.max(span.startRow, visibleTop);
  const lastVisible = Math.min(span.endRow, visibleTop + viewportRows - 1);
  for (let row = firstVisible; row <= lastVisible; row++) {
    const line = lineAt(row);
    if (line === undefined) continue;
    const startCol = row === span.startRow ? span.startCol : 0;
    const endCol = row === span.endRow ? span.endCol : columns;
    const slice = cellSlice(line, startCol, endCol);
    if (slice.text.length > 0) {
      segments.push({ row: row - visibleTop, col: slice.col, text: slice.text });
    }
  }
  return segments;
}

/** 选区纯文本（旧式快照入口，委托给状态机 getSelectedText） */
export function selectionText(sel: Selection, lineAt: (row: number) => string | undefined): string {
  return getSelectedText({ anchor: sel.anchor, focus: sel.focus, isDragging: false }, lineAt);
}
