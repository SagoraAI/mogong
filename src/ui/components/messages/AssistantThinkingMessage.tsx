import { Text } from 'ink';
import { thinkingLine } from '../../message-format.js';

/** 助手思考行（折叠为单行，展开为完整文本） */
export function AssistantThinkingMessage({
  thinking,
  expanded = false,
  columns,
}: {
  thinking: string;
  expanded?: boolean;
  columns?: number;
}) {
  return <Text dimColor>{thinkingLine(thinking, expanded, columns)}</Text>;
}
