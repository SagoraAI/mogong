import type { SlashCommandHint } from '../../types/message.js';
import { HistorySearchInput } from './HistorySearchInput.js';
import { PromptInputFooterSuggestions } from './PromptInputFooterSuggestions.js';

export interface PromptInputFooterProps {
  historySearch: { header: string; hasMatch: boolean } | null;
  suggestions: SlashCommandHint[];
  activeIdx: number;
}

/**
 * 输入框上方提示区（历史搜索标题 + 斜杠命令补全列表）。
 */
export function PromptInputFooter({ historySearch, suggestions, activeIdx }: PromptInputFooterProps) {
  return (
    <>
      {historySearch ? <HistorySearchInput header={historySearch.header} hasMatch={historySearch.hasMatch} /> : null}
      <PromptInputFooterSuggestions suggestions={suggestions} activeIdx={activeIdx} />
    </>
  );
}
