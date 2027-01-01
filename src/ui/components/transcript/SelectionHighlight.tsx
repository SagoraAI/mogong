import { Box, Text } from 'ink';
import type { SelectionSegment } from '../../ink/selection.js';

/** 转录选区高亮覆盖层（按视口相对行列绝对定位反显） */
export function SelectionHighlight({ segments }: { segments: SelectionSegment[] }) {
  return (
    <>
      {segments.map((seg) => (
        <Box key={`sel-${seg.row}-${seg.col}`} position="absolute" marginTop={seg.row} marginLeft={seg.col}>
          <Text inverse>{seg.text}</Text>
        </Box>
      ))}
    </>
  );
}
