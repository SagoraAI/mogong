import { Box, Text } from 'ink';
import type { MdStyle } from '../../utils/markdown.js';
import { layoutMarkdown } from '../../utils/markdown.js';

function mdTextProps(style: MdStyle): {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  dimColor?: boolean;
  color?: string;
} {
  const props: {
    bold?: boolean;
    italic?: boolean;
    underline?: boolean;
    dimColor?: boolean;
    color?: string;
  } = {};
  if (style.bold) props.bold = true;
  if (style.italic) props.italic = true;
  if (style.underline) props.underline = true;
  if (style.dim) props.dimColor = true;
  if (style.color) props.color = style.color;
  return props;
}

/** Markdown 渲染组件：按终端宽度逐行渲染带样式的 span（与 itemPlainLines 共用 layoutMarkdown） */
export function MarkdownView({
  text,
  columns,
  dimColor = false,
}: {
  text: string;
  columns: number;
  dimColor?: boolean;
}) {
  const lines = layoutMarkdown(text, columns);
  return (
    <Box flexDirection="column">
      {lines.map((spans, i) => (
        <Text key={i} wrap="truncate-end" dimColor={dimColor || undefined}>
          {spans.length === 0
            ? ' '
            : spans.map((sp, j) => (
                <Text key={j} {...mdTextProps(sp.style)}>
                  {sp.text}
                </Text>
              ))}
        </Text>
      ))}
    </Box>
  );
}
