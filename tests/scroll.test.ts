import { describe, expect, it } from 'vitest';
import {
  computeScrollLayout,
  OVERSCAN_ROWS,
  parseSgrMouse,
  virtualItemRange,
  visibleItemRange,
} from '../src/ui/scroll.js';

describe('转录滚动视口', () => {
  it('parseSgrMouse 解析滚轮/点击/释放与修饰键', () => {
    expect(parseSgrMouse('[<64;10;5M')).toMatchObject({ x: 10, y: 5, action: 'press', wheel: 'up', leftPress: false });
    expect(parseSgrMouse('[<65;10;5M')?.wheel).toBe('down');
    expect(parseSgrMouse('[<69;10;5M')?.wheel).toBe('down');
    expect(parseSgrMouse('[<0;10;5M')).toMatchObject({
      leftPress: true,
      leftDrag: false,
      leftRelease: false,
      wheel: null,
    });
    expect(parseSgrMouse('[<0;10;5m')).toMatchObject({
      leftPress: false,
      leftDrag: false,
      leftRelease: true,
      action: 'release',
    });
    // 右键按下（button 2）
    expect(parseSgrMouse('[<2;10;5M')).toMatchObject({ rightPress: true, leftPress: false, leftDrag: false });
    expect(parseSgrMouse('[<0;10;5M')).toMatchObject({ rightPress: false });
    // 按住左键拖动（motion 位 32）
    expect(parseSgrMouse('[<32;12;7M')).toMatchObject({
      x: 12,
      y: 7,
      leftPress: false,
      leftDrag: true,
      leftRelease: false,
    });
    expect(parseSgrMouse('hello')).toBeUndefined();
    expect(parseSgrMouse('[<64;10;5')).toBeUndefined();
  });

  it('computeScrollLayout：贴底跟随、上滚显示提示行、超出范围回弹到底', () => {
    const base = { termRows: 30, contentBelowRows: 10, totalRows: 100 };
    // 贴底：viewport = 30-1-10 = 19，scrollTop = 100-19 = 81
    const follow = computeScrollLayout({ ...base, follow: true, scrollTop: 0 });
    expect(follow).toEqual({
      hintRows: 0,
      viewportRows: 19,
      bottomTop: 81,
      effectiveFollow: true,
      effectiveScrollTop: 81,
    });
    // 上滚：多出 1 行提示，视口 18
    const up = computeScrollLayout({ ...base, follow: false, scrollTop: 40 });
    expect(up).toEqual({
      hintRows: 1,
      viewportRows: 18,
      bottomTop: 82,
      effectiveFollow: false,
      effectiveScrollTop: 40,
    });
    // scrollTop 已在新的 bottomTop 之外 → 视为贴底并收回提示行
    const clamped = computeScrollLayout({ ...base, follow: false, scrollTop: 90 });
    expect(clamped).toEqual({
      hintRows: 0,
      viewportRows: 19,
      bottomTop: 81,
      effectiveFollow: true,
      effectiveScrollTop: 81,
    });
    // 内容不足一个视口：没有可滚动空间，不显示提示
    const short = computeScrollLayout({
      termRows: 30,
      contentBelowRows: 10,
      totalRows: 5,
      follow: false,
      scrollTop: 0,
    });
    expect(short).toEqual({
      hintRows: 0,
      viewportRows: 19,
      bottomTop: 0,
      effectiveFollow: true,
      effectiveScrollTop: 0,
    });
  });

  it('virtualItemRange 加入上下 overscan 窗口，innerOffset 仍相对 scrollTop 对齐', () => {
    const rows = [4, 3, 5, 2];
    // overscan=0 时等价于 visibleItemRange
    expect(virtualItemRange(rows, 5, 5, 0)).toEqual({ first: 1, last: 3, innerOffset: 1 });
    // 加上 overscan 会多渲染窗口上方/下方的 item，innerOffset 为渲染首项到 scrollTop 的距离
    expect(virtualItemRange(rows, 5, 5, 4)).toEqual({ first: 0, last: 4, innerOffset: 5 });
    expect(virtualItemRange([10, 10, 10, 10], 12, 5, 3)).toEqual({ first: 0, last: 2, innerOffset: 12 });
    expect(OVERSCAN_ROWS).toBe(80);
    expect(virtualItemRange(rows, 0, 0)).toEqual({ first: 4, last: 4, innerOffset: 0 });
    expect(virtualItemRange([], 0, 5)).toEqual({ first: 0, last: 0, innerOffset: 0 });
  });

  it('visibleItemRange 找可见 item 区间与顶部裁剪量', () => {
    const rows = [4, 3, 5, 2];
    // 可见 [0, 6) → item0(0..4) + item1(4..7)
    expect(visibleItemRange(rows, 0, 6)).toEqual({ first: 0, last: 2, innerOffset: 0 });
    // 可见 [5, 10) → item1(4..7) 顶部裁 1 行 + item2(7..12)
    expect(visibleItemRange(rows, 5, 5)).toEqual({ first: 1, last: 3, innerOffset: 1 });
    // 视口为 0 或越界
    expect(visibleItemRange(rows, 0, 0)).toEqual({ first: 4, last: 4, innerOffset: 0 });
    expect(visibleItemRange(rows, 100, 5)).toEqual({ first: 4, last: 4, innerOffset: 0 });
    expect(visibleItemRange([], 0, 5)).toEqual({ first: 0, last: 0, innerOffset: 0 });
  });
});
