import { Box, Text } from 'ink';
import { summaryText } from '../../message-format.js';
import type { TranscriptItem } from '../../types/message.js';

export function TurnSummaryMessage({ item }: { item: Extract<TranscriptItem, { kind: 'summary' }> }) {
  const text = summaryText(item);
  const sepIdx = item.failed > 0 ? text.lastIndexOf(' · ') : -1;
  const main = sepIdx === -1 ? text : text.slice(0, sepIdx);
  const tail = sepIdx === -1 ? '' : text.slice(sepIdx + 3);
  return (
    <Box marginTop={1}>
      <Text dimColor={!item.active}>
        {main}
        {tail ? <Text color="red"> · {tail}</Text> : null}
      </Text>
    </Box>
  );
}
