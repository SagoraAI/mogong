import { Box, Text } from 'ink';
import { type MessageKey, t } from '../../i18n.js';
import { truncateToWidth } from '../message-format.js';

const TIP_KEYS: MessageKey[] = ['tui.tipHelp', 'tui.tipCopy', 'tui.tipExpand', 'tui.tipPaste', 'tui.tipScroll'];

export const TIP_COUNT = TIP_KEYS.length;

/** 输入框上方的 Tip 提示行占用的行数（无 marginTop，直接贴在输入框上方） */
export const TIP_ROWS = 1;

/** 输入框上方的轮换 Tip 提示行（`Tip: ...`） */
export function TipLine({ columns, index }: { columns: number; index: number }) {
  const key = TIP_KEYS[((index % TIP_COUNT) + TIP_COUNT) % TIP_COUNT]!;
  return (
    <Box width={columns} flexShrink={0}>
      <Text dimColor>{truncateToWidth(t(key), columns)}</Text>
    </Box>
  );
}
