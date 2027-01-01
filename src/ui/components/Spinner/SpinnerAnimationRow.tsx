import { Box, Text } from 'ink';
import { t } from '../../../i18n.js';
import { formatElapsedSeconds } from '../../message-format.js';
import { SpinnerGlyph } from './SpinnerGlyph.js';
import { runningVerbAt } from './verbs.js';

export interface RunningStatusProps {
  columns: number;
  spinnerFrame: number;
  elapsedMs: number;
  outputTokens: number;
  /** 思考阶段耗时（思考结束后传入），未结束/未思考为 null */
  thoughtMs: number | null;
}

/** 运行中实时状态行占用的行数（marginTop + 单行） */
export const RUNNING_STATUS_ROWS = 2;

/** 运行中的实时状态行：旋转动词 + (已用时 · 已生成 tokens · 思考用时) */
export function SpinnerAnimationRow({ columns, spinnerFrame, elapsedMs, outputTokens, thoughtMs }: RunningStatusProps) {
  const verb = runningVerbAt(elapsedMs);
  const parts = [formatElapsedSeconds(elapsedMs), t('tui.runningTokens', { n: outputTokens })];
  if (thoughtMs !== null) {
    const secs = Math.round(thoughtMs / 1000);
    if (secs >= 1) parts.push(t('tui.runningThought', { n: secs }));
  }
  return (
    <Box width={columns} flexShrink={0} marginTop={1}>
      <Text wrap="truncate-end">
        <SpinnerGlyph frame={spinnerFrame} /> <Text>{verb}…</Text> <Text dimColor>({parts.join(' · ')})</Text>
      </Text>
    </Box>
  );
}

/** 兼容名称：RunningStatus === SpinnerAnimationRow */
export const RunningStatus = SpinnerAnimationRow;
