import { Box, Text } from 'ink';
import { backgroundText } from '../../message-format.js';
import type { TranscriptItem } from '../../types/message.js';

export function BackgroundNotificationMessage({ item }: { item: Extract<TranscriptItem, { kind: 'background' }> }) {
  return (
    <Box marginTop={1}>
      <Text>{backgroundText(item)}</Text>
    </Box>
  );
}
