import { Box } from 'ink';
import type { ReactNode } from 'react';

export interface ScrollBoxProps {
  /** 视口高度（行）；<=0 时不渲染 */
  height: number;
  width?: number;
  /** 内容顶部被滚出视口的行数（通过负 marginTop 平移内容） */
  contentOffset?: number;
  /** 视口内容（按行排列的条目） */
  children?: ReactNode;
  /** 覆盖在视口上的绝对定位内容（如选区高亮），坐标相对视口顶部 */
  overlay?: ReactNode;
  flexShrink?: number;
}

/**
 * 裁剪视口容器。
 * 外层固定高度并 overflow="hidden"，内层用负 marginTop 表示滚动偏移；
 * 只渲染传入的子项（配合 useTranscriptViewport 的 overscan 窗口做虚拟滚动）。
 */
export function ScrollBox({ height, width, contentOffset = 0, children, overlay, flexShrink = 0 }: ScrollBoxProps) {
  if (height <= 0) return null;
  return (
    <Box height={height} width={width} overflow="hidden" flexDirection="column" flexShrink={flexShrink}>
      <Box flexDirection="column" flexShrink={0} marginTop={-contentOffset}>
        {children}
      </Box>
      {overlay}
    </Box>
  );
}
