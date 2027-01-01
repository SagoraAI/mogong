import { Box, Text } from 'ink';
import type { TranscriptItem } from '../../types/message.js';

/** 提线木偶「木头人」：提线板 + 木偶，呼应「墨工」的手艺意象 */
export const LOGO_ART = ['  (o_o)', ' ───┼───', '   / \\'].join('\n');

export function BannerMessage({ item }: { item: Extract<TranscriptItem, { kind: 'banner' }> }) {
  return (
    <Box marginTop={1} flexDirection="row" alignItems="center">
      <Box flexShrink={0}>
        <Text bold color="cyan">
          {LOGO_ART}
        </Text>
      </Box>
      <Box marginLeft={2} flexDirection="column" flexShrink={1}>
        <Text>
          <Text bold color="cyan">
            墨工 Mogong
          </Text>
          <Text dimColor> v{item.version}</Text>
        </Text>
        <Text dimColor>
          {item.provider}/{item.model} · {item.billing}
        </Text>
        <Text dimColor>{item.cwd}</Text>
      </Box>
    </Box>
  );
}
