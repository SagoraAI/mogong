import { Box, Text } from 'ink';
import type { TranscriptItem } from '../../types/message.js';

export function UserPromptMessage({ item }: { item: Extract<TranscriptItem, { kind: 'user' }> }) {
  return (
    <Box marginTop={1}>
      <Text>
        <Text color="cyan" bold>
          ❯{' '}
        </Text>
        {item.text}
      </Text>
    </Box>
  );
}
