import { Box, Text } from 'ink';
import { hasMarkdownSyntax } from '../../../utils/markdown.js';
import type { TranscriptItem } from '../../types/message.js';
import { MarkdownView } from '../MarkdownView.js';
import { AssistantThinkingMessage } from './AssistantThinkingMessage.js';

export function AssistantTextMessage({
  item,
  expanded = false,
  columns,
}: {
  item: Extract<TranscriptItem, { kind: 'assistant' }>;
  expanded?: boolean;
  columns?: number;
}) {
  return (
    <Box marginTop={1} flexDirection="column">
      {item.thinking ? (
        <AssistantThinkingMessage thinking={item.thinking} expanded={expanded} columns={columns} />
      ) : null}
      {item.text ? (
        hasMarkdownSyntax(item.text) ? (
          <MarkdownView text={item.text} columns={columns ?? 80} />
        ) : (
          <Text>{item.text}</Text>
        )
      ) : null}
    </Box>
  );
}
