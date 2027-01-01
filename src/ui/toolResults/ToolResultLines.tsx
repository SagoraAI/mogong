import { Text } from 'ink';
import { toolDisplayLines } from '../message-format.js';

/** 工具结果的 `⎿` 输出行（首行 `  ⎿  `，续行缩进 5 列） */
export function ToolResultLines({ output, expanded = false }: { output: string; expanded?: boolean }) {
  return (
    <>
      {toolDisplayLines(output, expanded).map((line, i) => (
        <Text key={i} dimColor>
          {i === 0 ? '  ⎿  ' : '     '}
          {line}
        </Text>
      ))}
    </>
  );
}
