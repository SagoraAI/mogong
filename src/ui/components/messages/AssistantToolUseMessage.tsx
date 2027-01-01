import { Box, Text } from 'ink';
import { t } from '../../../i18n.js';
import { formatDuration } from '../../message-format.js';
import { ToolResultMessage } from '../../toolResults/index.js';
import type { TranscriptItem } from '../../types/message.js';

export function AssistantToolUseMessage({
  item,
  expanded = false,
}: {
  item: Extract<TranscriptItem, { kind: 'tool' }>;
  expanded?: boolean;
}) {
  const color: 'green' | 'red' | 'gray' = item.status === 'done' ? 'green' : item.status === 'error' ? 'red' : 'gray';
  return (
    <Box marginTop={1} flexDirection="column">
      <Text>
        <Text color={color}>● </Text>
        {item.description ? (
          <Text bold>{item.description}</Text>
        ) : (
          <>
            <Text bold>{item.name}</Text>
            <Text>
              (<Text dimColor>{item.summary}</Text>)
            </Text>
          </>
        )}
        {item.durationMs > 0 ? <Text dimColor> · {formatDuration(item.durationMs)}</Text> : null}
        {item.status === 'denied' ? <Text color="gray"> · {t('tui.denied')}</Text> : null}
      </Text>
      <ToolResultMessage name={item.name} output={item.output} expanded={expanded} />
    </Box>
  );
}
