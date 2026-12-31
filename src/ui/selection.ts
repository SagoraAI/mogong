import stringWidth from 'string-width';

/** 转录坐标：row 为绝对显示行（0-based），col 为显示列（0-based，CJK 宽字符占 2 列） */
export interface SelectionPos {
  row: number;
  col: number;
}

export interface Selection {
  anchor: SelectionPos;
  focus: SelectionPos;
}

/** 归一化后的选区（按阅读顺序；endCol 为开区间，即最后一个被选中的单元格 +1） */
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
  const { anchor, focus } = sel;
  const anchorFirst = anchor.row < focus.row || (anchor.row === focus.row && anchor.col <= focus.col);
  const start = anchorFirst ? anchor : focus;
  const end = anchorFirst ? focus : anchor;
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

/** 选区纯文本：逐行按列区间截取并去掉行尾空白，用 \n 连接 */
export function selectionText(sel: Selection, lineAt: (row: number) => string | undefined): string {
  const span = normalizeSelection(sel);
  const lines: string[] = [];
  for (let row = span.startRow; row <= span.endRow; row++) {
    const line = lineAt(row) ?? '';
    const startCol = row === span.startRow ? span.startCol : 0;
    const endCol = row === span.endRow ? span.endCol : Number.MAX_SAFE_INTEGER;
    lines.push(cellSlice(line, startCol, endCol).text.replace(/\s+$/, ''));
  }
  return lines.join('\n');
}
