import { Box, Text } from 'ink';
import { t } from '../../i18n.js';
import { formatTokens } from '../message-format.js';

export interface StatusBarProps {
  version: string;
  provider: string;
  model: string;
  mode: string;
  inputTokens: number;
  outputTokens: number;
  contextRatio: number;
  sessionId: string;
  busy: boolean;
  spinnerFrame: number;
  /** 临时提示（如“已复制 N 字符”），显示时替换 mode 位置 */
  notice?: string | null;
  /** Ctrl+L 重绘计数：奇偶变化插入零宽 ANSI 转义，强制 Ink 重画整帧 */
  redrawNonce?: number;
}

export function StatusBar(props: StatusBarProps) {
  const pct = Math.round(Math.max(0, Math.min(1, props.contextRatio)) * 100);
  return (
    <Box justifyContent="space-between" width="100%" marginTop={1}>
      <Text dimColor wrap="truncate-end">
        {props.redrawNonce && props.redrawNonce % 2 === 1 ? '\x1b[0m' : ''}✻ mogong v{props.version} · {props.provider}/
        {props.model} · {props.notice ?? props.mode}
      </Text>
      <Text dimColor wrap="truncate-end">
        {props.busy ? `${t('tui.runningEsc')} · ` : ''}↑{formatTokens(props.inputTokens)} ↓
        {formatTokens(props.outputTokens)} · ctx {pct}% · {props.sessionId}
      </Text>
    </Box>
  );
}
