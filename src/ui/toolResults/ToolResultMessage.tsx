import { BashToolResultMessage } from './BashToolResultMessage.js';
import { GenericToolResultMessage } from './GenericToolResultMessage.js';

/** 按工具名分发工具结果渲染 */
export function ToolResultMessage({
  name,
  output,
  expanded = false,
}: {
  name: string;
  output: string;
  expanded?: boolean;
}) {
  return name === 'Bash' ? (
    <BashToolResultMessage output={output} expanded={expanded} />
  ) : (
    <GenericToolResultMessage output={output} expanded={expanded} />
  );
}
