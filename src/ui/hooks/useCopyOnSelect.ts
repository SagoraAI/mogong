import { useEffect, useRef } from 'react';
import type { SelectionOperations } from './useTextSelection.js';

/**
 * 拖选结束后的自动复制：
 * 拖选结束（isDragging=false 且存在选区）时自动复制到剪贴板并保留高亮；
 * copiedRef 防止同一次选区在重复通知时重复复制；空白选区不写入剪贴板。
 */
export function useCopyOnSelect(
  selection: SelectionOperations,
  isActive: boolean,
  onCopied?: (text: string) => void,
): void {
  const copiedRef = useRef(false);
  const onCopiedRef = useRef(onCopied);
  onCopiedRef.current = onCopied;

  useEffect(() => {
    if (!isActive) return;
    const unsubscribe = selection.subscribe(() => {
      const st = selection.getState();
      const has = selection.hasSelection();
      // 拖动进行中：等待松开
      if (st?.isDragging) {
        copiedRef.current = false;
        return;
      }
      // 无选区（被清除或单击未拖动）：重置状态
      if (!has) {
        copiedRef.current = false;
        return;
      }
      // 这一次选区已经复制过，忽略重复通知
      if (copiedRef.current) return;
      const text = selection.copySelectionNoClear();
      if (!text?.trim()) {
        copiedRef.current = true;
        return;
      }
      copiedRef.current = true;
      onCopiedRef.current?.(text);
    });
    return unsubscribe;
  }, [isActive, selection]);
}
