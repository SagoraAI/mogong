import { useState } from 'react';

export interface UseInputHistoryResult {
  history: string[];
  histIdx: number;
  /** 记录一条提交历史；dedupeLast 为 true 时与最后一条相同则不重复追加 */
  record: (text: string, opts?: { dedupeLast?: boolean }) => void;
  resetIndex: () => void;
  /** 上方向键：返回上一条历史（没有历史时返回 null） */
  previous: () => string | null;
  /** 下方向键：返回下一条历史；null 表示当前不在浏览历史，empty 表示越过末尾回到空输入 */
  next: () => { kind: 'entry'; text: string } | { kind: 'empty' } | null;
}

/** 输入框提交历史与上下键浏览状态 */
export function useInputHistory(): UseInputHistoryResult {
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);

  const record = (text: string, opts?: { dedupeLast?: boolean }): void => {
    setHistory((prev) => (opts?.dedupeLast && prev[prev.length - 1] === text ? prev : [...prev, text]));
    setHistIdx(-1);
  };

  const resetIndex = (): void => {
    setHistIdx(-1);
  };

  const previous = (): string | null => {
    if (history.length === 0) return null;
    const nextIdx = histIdx === -1 ? history.length - 1 : Math.max(0, histIdx - 1);
    setHistIdx(nextIdx);
    return history[nextIdx] ?? '';
  };

  const next = (): { kind: 'entry'; text: string } | { kind: 'empty' } | null => {
    if (histIdx === -1) return null;
    const nextIdx = histIdx + 1;
    if (nextIdx >= history.length) {
      setHistIdx(-1);
      return { kind: 'empty' };
    }
    setHistIdx(nextIdx);
    return { kind: 'entry', text: history[nextIdx] ?? '' };
  };

  return { history, histIdx, record, resetIndex, previous, next };
}
