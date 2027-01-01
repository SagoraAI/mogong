import { useState } from 'react';
import { t } from '../../../i18n.js';
import { wrapLines } from '../../layout.js';
import { historyMatches, historySearchHeader, wrapMatchIndex } from './historySearch.js';
import type { InputAtom } from './inputBuffer.js';

export interface HistorySearchState {
  query: string;
  matchIdx: number;
  savedAtoms: InputAtom[];
  savedCursor: number;
}

export interface UseHistorySearchOptions {
  history: readonly string[];
  columns: number;
}

export interface UseHistorySearchResult {
  state: HistorySearchState | null;
  searchMatches: number[];
  matchIdx: number;
  matchEntry: string | undefined;
  header: string;
  rows: number;
  /** 打开历史搜索，保存当前输入用于取消时恢复 */
  open: (savedAtoms: InputAtom[], savedCursor: number) => void;
  close: () => void;
  appendQuery: (chunk: string) => void;
  backspaceQuery: () => void;
  nextMatch: () => void;
}

/** Ctrl+R 反向历史搜索模式状态 */
export function useHistorySearch({ history, columns }: UseHistorySearchOptions): UseHistorySearchResult {
  const [state, setState] = useState<HistorySearchState | null>(null);

  const searchMatches = state ? historyMatches(history, state.query) : [];
  const matchIdx = state && searchMatches.length > 0 ? wrapMatchIndex(searchMatches.length, state.matchIdx) : -1;
  const matchEntry = matchIdx >= 0 ? history[searchMatches[matchIdx]!] : undefined;
  const header = state
    ? historySearchHeader(t('tui.historySearchPrefix'), state.query, matchEntry, t('tui.historySearchNoMatch'))
    : '';
  const rows = state ? wrapLines(header, columns) + 1 : 0;

  const open = (savedAtoms: InputAtom[], savedCursor: number): void => {
    setState({ query: '', matchIdx: 0, savedAtoms, savedCursor });
  };
  const close = (): void => setState(null);
  const appendQuery = (chunk: string): void => {
    setState((s) => (s ? { ...s, query: s.query + chunk, matchIdx: 0 } : s));
  };
  const backspaceQuery = (): void => {
    setState((s) => (s ? { ...s, query: Array.from(s.query).slice(0, -1).join(''), matchIdx: 0 } : s));
  };
  const nextMatch = (): void => {
    if (searchMatches.length > 0) {
      setState((s) => (s ? { ...s, matchIdx: wrapMatchIndex(searchMatches.length, s.matchIdx + 1) } : s));
    }
  };

  return {
    state,
    searchMatches,
    matchIdx,
    matchEntry,
    header,
    rows,
    open,
    close,
    appendQuery,
    backspaceQuery,
    nextMatch,
  };
}
