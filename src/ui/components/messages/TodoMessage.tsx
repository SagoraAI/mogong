import { Box, Text } from 'ink';
import type { TranscriptItem } from '../../types/message.js';

export function TodoMessage({ item }: { item: Extract<TranscriptItem, { kind: 'todos' }> }) {
  return (
    <Box marginTop={1} flexDirection="column">
      {item.todos.map((t, i) => {
        const icon = t.status === 'completed' ? '☑' : t.status === 'in_progress' ? '◐' : '☐';
        const color: 'green' | 'yellow' | undefined =
          t.status === 'completed' ? 'green' : t.status === 'in_progress' ? 'yellow' : undefined;
        return (
          <Text key={i} color={color}>
            {icon} {t.content}
            {t.status === 'in_progress' && t.activeForm ? `（${t.activeForm}）` : ''}
          </Text>
        );
      })}
    </Box>
  );
}
