import { Box, Text } from 'ink';

/** Ctrl+R 历史搜索头部 */
export function HistorySearchInput({ header, hasMatch }: { header: string; hasMatch: boolean }) {
  return (
    <Box marginBottom={1}>
      <Text wrap="truncate-end" color={hasMatch ? 'cyan' : 'red'}>
        {header}
      </Text>
    </Box>
  );
}
