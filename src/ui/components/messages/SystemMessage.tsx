import { Box, Text } from 'ink';
import type { TranscriptItem } from '../../types/message.js';

export function SystemMessage({ item }: { item: Extract<TranscriptItem, { kind: 'system' }> }) {
  const color: 'red' | 'yellow' | 'gray' = item.level === 'error' ? 'red' : item.level === 'warn' ? 'yellow' : 'gray';
  const prefix = item.level === 'error' ? '✖' : item.level === 'warn' ? '⚠' : 'ℹ';
  return (
    <Box marginTop={1}>
      <Text color={color}>
        {prefix} {item.text}
      </Text>
    </Box>
  );
}
