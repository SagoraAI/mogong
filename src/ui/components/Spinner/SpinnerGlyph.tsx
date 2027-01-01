import { Text } from 'ink';

/** 运行中状态行的动画帧（平台差异：Linux 第 3 帧用 *） */
export const SPINNER = process.platform === 'darwin' ? ['·', '✢', '✳', '✶', '✻', '✽'] : ['·', '✢', '*', '✶', '✻', '✽'];

export function SpinnerGlyph({ frame }: { frame: number }) {
  return <Text color="cyan">{SPINNER[frame % SPINNER.length]}</Text>;
}
