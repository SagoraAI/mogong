import { Text } from 'ink';
import { liveBashCommandLines } from './bashLive.js';

/** 运行中 Bash 的命令预览（`  ⎿  $ cmd`，最多 5 行） */
export function BashCommandPreview({
  command,
  columns,
  elapsedMs,
}: {
  command: string;
  columns: number;
  elapsedMs?: number;
}) {
  return (
    <>
      {liveBashCommandLines(command, columns, elapsedMs).map((line, i) => (
        <Text key={i} dimColor>
          {line}
        </Text>
      ))}
    </>
  );
}
