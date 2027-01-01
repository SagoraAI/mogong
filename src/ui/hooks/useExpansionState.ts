import { useState } from 'react';

export interface UseExpansionStateOptions {
  /** 折叠/展开状态变化时清理行高与纯文本缓存；id 为空表示清空全部 */
  onInvalidate?: (id?: number) => void;
}

export interface UseExpansionStateResult {
  /** 是否处于明细/展开视图（Ctrl+O） */
  expandAll: boolean;
  /** 某条消息当前是否展开 */
  isExpanded: (id: number) => boolean;
  /** 切换单条消息的展开状态，返回切换后的展开状态 */
  toggleExpanded: (id: number) => boolean;
  /** Ctrl+O：折叠形态 ↔ 明细形态（进入明细时默认全部展开） */
  toggleExpandAll: () => void;
  /** Ctrl+E（明细视图）：全部展开 ↔ 折叠预览 */
  toggleTranscriptShowAll: () => void;
  /** 清空转录（/clear、/resume）时恢复默认折叠 */
  reset: () => void;
}

/** 转录折叠/明细展开状态（折叠视图 + 单条展开覆盖） */
export function useExpansionState({ onInvalidate }: UseExpansionStateOptions = {}): UseExpansionStateResult {
  const [expandAll, setExpandAll] = useState(false);
  const [expandOverrides, setExpandOverrides] = useState<Record<number, boolean>>({});
  const [transcriptShowAll, setTranscriptShowAll] = useState(true);

  const isExpanded = (id: number): boolean => expandOverrides[id] ?? (expandAll ? transcriptShowAll : false);

  const toggleExpanded = (id: number): boolean => {
    onInvalidate?.(id);
    const next = !isExpanded(id);
    setExpandOverrides((prev) => ({ ...prev, [id]: next }));
    return next;
  };

  const toggleExpandAll = (): void => {
    onInvalidate?.();
    setExpandOverrides({});
    setTranscriptShowAll(true);
    setExpandAll((v) => !v);
  };

  const toggleTranscriptShowAll = (): void => {
    onInvalidate?.();
    setExpandOverrides({});
    setTranscriptShowAll((v) => !v);
  };

  const reset = (): void => {
    setExpandAll(false);
    setExpandOverrides({});
  };

  return {
    expandAll,
    isExpanded,
    toggleExpanded,
    toggleExpandAll,
    toggleTranscriptShowAll,
    reset,
  };
}
