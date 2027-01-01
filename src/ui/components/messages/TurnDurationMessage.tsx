import { Box, Text } from 'ink';
import { completionText } from '../../message-format.js';
import type { TranscriptItem } from '../../types/message.js';

export function TurnDurationMessage({ item }: { item: Extract<TranscriptItem, { kind: 'completion' }> }) {
  return (
    <Box marginTop={1}>
      <Text dimColor>{completionText(item)}</Text>
    </Box>
  );
}
