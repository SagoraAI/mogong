/** SGR 鼠标事件（DECSET 1002 + 1006）解析结果 */
export interface SgrMouseEvent {
  /** 原始 button 编码（含修饰键位） */
  button: number;
  /** 1-based 列 */
  x: number;
  /** 1-based 行（相对终端顶部） */
  y: number;
  action: 'press' | 'release';
  wheel: 'up' | 'down' | null;
  leftPress: boolean;
  /** 右键按下（用于对当前选区再次复制 / 给出复制提示） */
  rightPress: boolean;
  /** 按住左键拖动（motion 事件） */
  leftDrag: boolean;
  /** 左键释放 */
  leftRelease: boolean;
}

/**
 * 解析 Ink useInput 传入的 SGR 鼠标序列。Ink 会剥掉开头的 ESC，
 * 因此终端发来的 `ESC[<64;10;5M` 会以 `[<64;10;5M` 形式到达。
 */
export function parseSgrMouse(input: string): SgrMouseEvent | undefined {
  const m = /^\[<(\d+);(\d+);(\d+)([Mm])$/.exec(input);
  if (!m) return undefined;
  const raw = Number(m[1]);
  const action = m[4] === 'M' ? 'press' : 'release';
  const buttonBits = raw & 3;
  const isWheel = (raw & 64) !== 0;
  const motion = (raw & 32) !== 0;
  const wheel = isWheel && action === 'press' ? (buttonBits === 0 ? 'up' : buttonBits === 1 ? 'down' : null) : null;
  const leftPress = action === 'press' && !isWheel && !motion && buttonBits === 0;
  const rightPress = action === 'press' && !isWheel && !motion && buttonBits === 2;
  const leftDrag = action === 'press' && !isWheel && motion && buttonBits === 0;
  const leftRelease = action === 'release' && !isWheel && buttonBits === 0;
  return { button: raw, x: Number(m[2]), y: Number(m[3]), action, wheel, leftPress, rightPress, leftDrag, leftRelease };
}

export function isSgrMouseInput(input: string): boolean {
  return parseSgrMouse(input) !== undefined;
}

export interface ScrollLayoutInput {
  termRows: number;
  /** 视口下方固定的动态区域行数（实时区、输入框、状态栏等，不含提示行） */
  contentBelowRows: number;
  /** 转录总行数 */
  totalRows: number;
  follow: boolean;
  scrollTop: number;
}

export interface ScrollLayout {
  /** 是否显示 "Jump to bottom" 提示行（0 或 1 行） */
  hintRows: number;
  viewportRows: number;
  /** 贴在底部时视口的滚动起点（最大合法 scrollTop） */
  bottomTop: number;
  effectiveFollow: boolean;
  effectiveScrollTop: number;
}

/** 计算转录视口尺寸与滚动位置：位于底部时自动贴底，上滚后保持位置并显示回底提示 */
export function computeScrollLayout(inp: ScrollLayoutInput): ScrollLayout {
  // 预留 1 行给 Ink 非全屏输出末尾的换行光标行
  const baseViewport = Math.max(0, inp.termRows - 1 - inp.contentBelowRows);
  let hintRows = inp.follow ? 0 : 1;
  let viewportRows = Math.max(0, baseViewport - hintRows);
  let bottomTop = Math.max(0, inp.totalRows - viewportRows);
  const effectiveFollow = inp.follow || inp.scrollTop >= bottomTop;
  if (effectiveFollow && hintRows === 1) {
    // 实际已在底部：不显示提示行，把该行还给视口
    hintRows = 0;
    viewportRows = baseViewport;
    bottomTop = Math.max(0, inp.totalRows - viewportRows);
  }
  const effectiveScrollTop = effectiveFollow ? bottomTop : Math.max(0, Math.min(inp.scrollTop, bottomTop));
  return { hintRows, viewportRows, bottomTop, effectiveFollow, effectiveScrollTop };
}

export interface VisibleRange {
  /** 首个可见 item 下标（含）；无可见项时为 items.length */
  first: number;
  /** 末个可见 item 下标（不含） */
  last: number;
  /** 首个可见 item 顶部被裁掉的行数（用于负 marginTop） */
  innerOffset: number;
}

/** 根据各 item 行数找出覆盖 [scrollTop, scrollTop + viewportRows) 的 item 区间 */
export function visibleItemRange(
  itemRowsList: readonly number[],
  scrollTop: number,
  viewportRows: number,
): VisibleRange {
  const count = itemRowsList.length;
  if (viewportRows <= 0 || count === 0) return { first: count, last: count, innerOffset: 0 };
  const viewEnd = scrollTop + viewportRows;
  let offset = 0;
  let first = -1;
  let last = -1;
  let innerOffset = 0;
  for (let i = 0; i < count; i++) {
    const end = offset + itemRowsList[i]!;
    if (end > scrollTop && offset < viewEnd) {
      if (first === -1) {
        first = i;
        innerOffset = scrollTop - offset;
      }
      last = i + 1;
    }
    offset = end;
  }
  if (first === -1) return { first: count, last: count, innerOffset: 0 };
  return { first, last, innerOffset };
}

/** 滚动一格的滚轮行数 */
export const WHEEL_SCROLL_LINES = 3;

/** 虚拟滚动 overscan 行数（OVERSCAN_ROWS） */
export const OVERSCAN_ROWS = 80;

/**
 * 带 overscan 的虚拟渲染区间：在可见行窗口上下各多渲染 overscanRows 行内容，
 * 减少快速滚动时的空白/抖动。innerOffset 为渲染首项顶部到当前 scrollTop 的行数
 * （传给 ScrollBox 作为 contentOffset，保持视口内容位置不变）。
 */
export function virtualItemRange(
  itemRowsList: readonly number[],
  scrollTop: number,
  viewportRows: number,
  overscanRows: number = OVERSCAN_ROWS,
): VisibleRange {
  const count = itemRowsList.length;
  if (viewportRows <= 0 || count === 0) return { first: count, last: count, innerOffset: 0 };
  const windowStart = Math.max(0, scrollTop - Math.max(0, overscanRows));
  const windowEnd = scrollTop + viewportRows + Math.max(0, overscanRows);
  let offset = 0;
  let first = -1;
  let last = -1;
  let innerOffset = 0;
  for (let i = 0; i < count; i++) {
    const end = offset + itemRowsList[i]!;
    if (end > windowStart && offset < windowEnd) {
      if (first === -1) {
        first = i;
        innerOffset = scrollTop - offset;
      }
      last = i + 1;
    }
    offset = end;
  }
  if (first === -1) return { first: count, last: count, innerOffset: 0 };
  return { first, last, innerOffset };
}
