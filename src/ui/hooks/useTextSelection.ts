import { useMemo, useRef, useState } from 'react';
import { copyToClipboard } from '../../utils/clipboard.js';
import type { SgrMouseEvent } from '../ink/scrollBox.js';
import {
  clearSelection as clearSelectionState,
  createSelectionState,
  finishSelection,
  getSelectedText,
  hasSelection,
  type Selection,
  type SelectionPos,
  type SelectionSegment,
  type SelectionState,
  selectionIsEmpty,
  selectionSegments,
  startSelection,
  updateSelection as updateSelectionState,
} from '../ink/selection.js';

export interface UseTextSelectionOptions {
  lineAt: (row: number) => string | undefined;
  onCopied?: (chars: number, method: string) => void;
  onCopyFailed?: (error: unknown) => void;
}

export interface MouseSelectionContext {
  termRows: number;
  contentBelowRows: number;
  viewportRows: number;
  hintRows: number;
  effectiveScrollTop: number;
  columns: number;
  hintScreenRow: number;
  onHintClick?: () => void;
  /**
   * 单击（未拖动或 ±1 列抖动）转录区时的业务处理；返回 true 表示已处理
   * （如折叠↔明细切换、展开单个工具结果），返回 false 时按拖选复制处理。
   */
  onClick?: (pos: SelectionPos, empty: boolean) => boolean;
}

/** 选区操作集合 */
export interface SelectionOperations {
  /** 复制当前选区并清除高亮，返回复制文本（无选区时返回空串） */
  copySelection: () => string;
  /** 复制当前选区但保留高亮（copy-on-select 用），返回复制文本 */
  copySelectionNoClear: () => string;
  clearSelection: () => void;
  hasSelection: () => boolean;
  getState: () => SelectionState | null;
  subscribe: (cb: () => void) => () => void;
}

export interface UseTextSelectionResult extends SelectionOperations {
  selection: Selection | null;
  selectionActive: boolean;
  hasAnySelection: () => boolean;
  segmentsFor: (visibleTop: number, viewportRows: number, columns: number) => SelectionSegment[];
  /** 处理鼠标按下/拖动/释放：视口内拖选，松开自动复制；视口外点击清除选区或触发回底 */
  handleMouse: (mouse: SgrMouseEvent, ctx: MouseSelectionContext) => void;
  /** 稳定的操作集合，供 useCopyOnSelect 等订阅（不随每次渲染变化） */
  operations: SelectionOperations;
}

/**
 * 转录文本选区与鼠标交互（SelectionState 状态机 + 自动复制订阅）。
 * 状态保存在稳定的 SelectionState ref 中，连续到达的 press/motion/release 立即生效。
 */
export function useTextSelection({ lineAt, onCopied, onCopyFailed }: UseTextSelectionOptions): UseTextSelectionResult {
  const lineAtRef = useRef(lineAt);
  lineAtRef.current = lineAt;
  const onCopiedRef = useRef(onCopied);
  onCopiedRef.current = onCopied;
  const onCopyFailedRef = useRef(onCopyFailed);
  onCopyFailedRef.current = onCopyFailed;

  const stateRef = useRef<SelectionState | null>(null);
  if (!stateRef.current) stateRef.current = createSelectionState();
  const listenersRef = useRef(new Set<() => void>());
  const [selection, setSelection] = useState<Selection | null>(null);

  const api = useMemo(() => {
    const sync = (): void => {
      const st = stateRef.current;
      setSelection(st && hasSelection(st) ? { anchor: { ...st.anchor! }, focus: { ...st.focus! } } : null);
    };
    const notify = (): void => {
      for (const cb of listenersRef.current) cb();
    };
    const mutate = (fn: () => void): void => {
      fn();
      sync();
      notify();
    };
    const copyText = (clearAfter: boolean): string => {
      const st = stateRef.current;
      if (!st || !hasSelection(st)) return '';
      const text = getSelectedText(st, lineAtRef.current);
      if (!text) return '';
      const chars = Array.from(text).length;
      try {
        const res = copyToClipboard(text);
        onCopiedRef.current?.(chars, res.method);
      } catch (err) {
        onCopyFailedRef.current?.(err);
        return '';
      }
      if (clearAfter) {
        clearSelectionState(st);
        sync();
        notify();
      }
      return text;
    };

    const copySelection = (): string => copyText(true);
    const copySelectionNoClear = (): string => copyText(false);
    const clear = (): void => {
      const st = stateRef.current;
      if (!st) return;
      if (!st.anchor && !st.focus && !st.isDragging) return;
      clearSelectionState(st);
      sync();
      notify();
    };
    const subscribe = (cb: () => void): (() => void) => {
      listenersRef.current.add(cb);
      return () => {
        listenersRef.current.delete(cb);
      };
    };
    const getState = (): SelectionState | null => stateRef.current;
    const hasSel = (): boolean => {
      const st = stateRef.current;
      return st !== null && hasSelection(st);
    };
    const hasAny = (): boolean => {
      const st = stateRef.current;
      return st !== null && (st.anchor !== null || st.focus !== null);
    };

    const segmentsFor = (visibleTop: number, viewportRows: number, columns: number): SelectionSegment[] => {
      const st = stateRef.current;
      if (!st || !hasSelection(st)) return [];
      return selectionSegments(
        { anchor: st.anchor!, focus: st.focus! },
        lineAtRef.current,
        visibleTop,
        viewportRows,
        columns,
      );
    };

    const handleMouse = (mouse: SgrMouseEvent, ctx: MouseSelectionContext): void => {
      const st = stateRef.current;
      if (!st || ctx.viewportRows <= 0) return;
      const frameHeight = ctx.viewportRows + ctx.hintRows + ctx.contentBelowRows;
      const viewportTop = ctx.termRows - frameHeight; // 视口首行对应的屏幕行号（1-based）
      const viewportBottom = viewportTop + ctx.viewportRows - 1;
      const inViewport = mouse.y >= viewportTop && mouse.y <= viewportBottom && mouse.x >= 1 && mouse.x <= ctx.columns;
      const cellAt = (m: SgrMouseEvent): SelectionPos => {
        const row = Math.max(
          ctx.effectiveScrollTop,
          Math.min(ctx.effectiveScrollTop + ctx.viewportRows - 1, ctx.effectiveScrollTop + (m.y - viewportTop)),
        );
        const col = Math.max(0, Math.min(ctx.columns - 1, m.x - 1));
        return { row, col };
      };
      if (mouse.leftPress) {
        if (inViewport) {
          const cell = cellAt(mouse);
          mutate(() => startSelection(st, cell.col, cell.row));
          return;
        }
        if (st.anchor || st.focus) clear();
        if (ctx.hintRows > 0 && mouse.y === ctx.hintScreenRow) ctx.onHintClick?.();
        return;
      }
      if (mouse.leftDrag) {
        if (!st.anchor) return;
        const cell = cellAt(mouse);
        mutate(() => updateSelectionState(st, cell.col, cell.row));
        return;
      }
      if (mouse.leftRelease) {
        if (!st.anchor) return;
        const anchor = st.anchor;
        const focused = hasSelection(st);
        const empty = !focused;
        const jitterClick = focused && st.focus!.row === anchor.row && Math.abs(st.focus!.col - anchor.col) <= 1;
        if (empty || jitterClick) {
          if (ctx.onClick?.(anchor, empty)) {
            if (st.isDragging) mutate(() => finishSelection(st));
            return;
          }
          if (empty) {
            clear();
            return;
          }
        }
        // 正常拖选/未处理的抖动：结束拖动并通知订阅者（useCopyOnSelect 自动复制，保留高亮）
        mutate(() => finishSelection(st));
      }
    };

    return {
      copySelection,
      copySelectionNoClear,
      clearSelection: clear,
      hasSelection: hasSel,
      getState,
      subscribe,
      hasAnySelection: hasAny,
      segmentsFor,
      handleMouse,
    };
  }, []);

  return {
    ...api,
    selection,
    selectionActive: selection !== null && !selectionIsEmpty(selection),
    operations: api,
  };
}
