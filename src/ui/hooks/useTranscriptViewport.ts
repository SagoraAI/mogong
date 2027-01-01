import { useRef, useState } from 'react';
import {
  computeScrollLayout,
  OVERSCAN_ROWS,
  type ScrollLayout,
  type VisibleRange,
  virtualItemRange,
} from '../ink/scrollBox.js';
import type { TranscriptItem } from '../types/message.js';

export interface UseTranscriptViewportOptions {
  termRows: number;
  contentBelowRows: number;
  totalRows: number;
  itemRowsList: readonly number[];
  /** 可见行上下额外渲染的 overscan 行数（默认 OVERSCAN_ROWS=80） */
  overscanRows?: number;
}

export interface UseTranscriptViewportResult {
  layout: ScrollLayout;
  /** 当前渲染的 item 窗口（可见区间 + 上下 overscan，由 virtualItemRange 计算） */
  range: VisibleRange;
  newSinceScroll: number;
  scrolledUpRef: React.MutableRefObject<boolean>;
  jumpToBottom: () => void;
  scrollByRows: (delta: number) => void;
  scrollToTop: () => void;
  reset: () => void;
  anchorAtCurrent: () => void;
  noteNewItem: (item: TranscriptItem) => void;
}

/**
 * 转录视口状态：
 * 计算视口尺寸/滚动位置/可见 item 区间；贴底时自动跟随最新输出，
 * 上滚后保持位置并累计新消息数用于回底提示，展开条目时可将视口顶部锚定在原位置。
 */
export function useTranscriptViewport({
  termRows,
  contentBelowRows,
  totalRows,
  itemRowsList,
  overscanRows = OVERSCAN_ROWS,
}: UseTranscriptViewportOptions): UseTranscriptViewportResult {
  const [follow, setFollow] = useState(true);
  const [scrollTop, setScrollTop] = useState(0);
  const [newSinceScroll, setNewSinceScroll] = useState(0);
  const scrolledUpRef = useRef(false);

  const layout = computeScrollLayout({
    termRows,
    contentBelowRows,
    totalRows,
    follow,
    scrollTop,
  });
  scrolledUpRef.current = !layout.effectiveFollow;
  const range = virtualItemRange(itemRowsList, layout.effectiveScrollTop, layout.viewportRows, overscanRows);

  const jumpToBottom = (): void => {
    scrolledUpRef.current = false;
    setFollow(true);
    setScrollTop(layout.bottomTop);
    setNewSinceScroll(0);
  };

  const scrollByRows = (delta: number): void => {
    const base = layout.effectiveFollow ? layout.bottomTop : layout.effectiveScrollTop;
    const next = Math.max(0, Math.min(layout.bottomTop, base + delta));
    if (next >= layout.bottomTop) jumpToBottom();
    else {
      setFollow(false);
      setScrollTop(next);
    }
  };

  const scrollToTop = (): void => {
    if (layout.bottomTop <= 0) {
      jumpToBottom();
      return;
    }
    setFollow(false);
    setScrollTop(0);
  };

  const reset = (): void => {
    scrolledUpRef.current = false;
    setFollow(true);
    setScrollTop(0);
    setNewSinceScroll(0);
  };

  const anchorAtCurrent = (): void => {
    if (layout.effectiveFollow) {
      setFollow(false);
      setScrollTop(layout.effectiveScrollTop);
    }
  };

  const noteNewItem = (item: TranscriptItem): void => {
    if (scrolledUpRef.current && (item.kind === 'user' || item.kind === 'assistant')) {
      setNewSinceScroll((n) => n + 1);
    }
  };

  return {
    layout,
    range,
    newSinceScroll,
    scrolledUpRef,
    jumpToBottom,
    scrollByRows,
    scrollToTop,
    reset,
    anchorAtCurrent,
    noteNewItem,
  };
}
