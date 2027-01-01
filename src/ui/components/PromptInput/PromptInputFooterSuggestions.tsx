import { Box, Text } from 'ink';
import { t } from '../../../i18n.js';
import type { SlashCommandHint } from '../../types/message.js';

export const SUGGESTION_MAX = 8;

export function matchSuggestions(value: string, commands?: SlashCommandHint[]): SlashCommandHint[] {
  if (!commands || commands.length === 0) return [];
  if (!value.startsWith('/') || /\s/.test(value)) return [];
  const query = value.slice(1).toLowerCase();
  return commands.filter((c) => c.name.toLowerCase().startsWith(query));
}

export function suggestionRows(matches: SlashCommandHint[]): number {
  if (matches.length === 0) return 0;
  const footer = matches.length > SUGGESTION_MAX ? 1 : 0;
  return 1 + Math.min(matches.length, SUGGESTION_MAX) + footer; // 间隔 + 列表行 + 底部提示
}

/** 斜杠命令补全列表 */
export function PromptInputFooterSuggestions({
  suggestions,
  activeIdx,
}: {
  suggestions: SlashCommandHint[];
  activeIdx: number;
}) {
  const totalSuggestions = suggestions.length;
  const windowSize = Math.min(totalSuggestions, SUGGESTION_MAX);
  const windowStart =
    totalSuggestions > SUGGESTION_MAX
      ? Math.max(0, Math.min(activeIdx - Math.floor(windowSize / 2), totalSuggestions - windowSize))
      : 0;
  const visibleSuggestions = suggestions.slice(windowStart, windowStart + windowSize);
  if (visibleSuggestions.length === 0) return null;
  return (
    <Box flexDirection="column" marginBottom={1}>
      {visibleSuggestions.map((cmd, i) => {
        const selected = windowStart + i === activeIdx;
        return (
          <Text key={cmd.name} wrap="truncate-end" color={selected ? 'cyan' : undefined} bold={selected}>
            {selected ? '❯ ' : '  '}/{cmd.name}
            {cmd.usage ? ` ${cmd.usage}` : ''}
            <Text dimColor> — {cmd.description}</Text>
          </Text>
        );
      })}
      {totalSuggestions > SUGGESTION_MAX ? (
        <Text dimColor wrap="truncate-end">
          {'  '}
          {t('tui.suggestMore', { n: totalSuggestions })}
        </Text>
      ) : null}
    </Box>
  );
}

export interface PromptSuggestionState {
  matches: SlashCommandHint[];
  activeIdx: number;
  reset: () => void;
  clearDismissed: () => void;
  dismiss: () => void;
  move: (delta: number) => void;
}
