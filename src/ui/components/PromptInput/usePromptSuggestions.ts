import { useState } from 'react';
import type { SlashCommandHint } from '../../types/message.js';
import { matchSuggestions, type PromptSuggestionState } from './PromptInputFooterSuggestions.js';

export interface UsePromptSuggestionsOptions {
  displayText: string;
  commands?: SlashCommandHint[];
  enabled: boolean;
}

/** 斜杠命令补全状态：匹配列表、当前选中项与关闭/重置 */
export function usePromptSuggestions({
  displayText,
  commands,
  enabled,
}: UsePromptSuggestionsOptions): PromptSuggestionState {
  const [suggestIdx, setSuggestIdx] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const matches = enabled && !dismissed ? matchSuggestions(displayText, commands) : [];
  const activeIdx = matches.length > 0 ? Math.min(suggestIdx, matches.length - 1) : -1;

  const reset = (): void => {
    setSuggestIdx(0);
    setDismissed(false);
  };
  const clearDismissed = (): void => setDismissed(false);
  const dismiss = (): void => setDismissed(true);
  const move = (delta: number): void => {
    if (matches.length > 0) {
      setSuggestIdx((activeIdx + delta + matches.length) % matches.length);
    }
  };

  return { matches, activeIdx, reset, clearDismissed, dismiss, move };
}
