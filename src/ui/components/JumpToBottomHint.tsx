import { Box, Text } from 'ink';
import { t } from '../../i18n.js';

/** 转录视口上滚时显示的回底提示行（点击该行或 Ctrl+End 回到最新输出） */
export function JumpToBottomHint({ columns, newCount }: { columns: number; newCount: number }) {
  const text =
    newCount <= 0
      ? t('tui.jumpToBottom')
      : newCount === 1
        ? t('tui.jumpToBottomNewOne')
        : t('tui.jumpToBottomNew', { n: newCount });
  return (
    <Box justifyContent="center" width={columns} flexShrink={0}>
      <Text color="cyan" wrap="truncate-end">
        {text}
      </Text>
    </Box>
  );
}
