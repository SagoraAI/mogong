import { ToolResultLines } from './ToolResultLines.js';

/** 通用工具结果渲染 */
export function GenericToolResultMessage({ output, expanded = false }: { output: string; expanded?: boolean }) {
  return <ToolResultLines output={output} expanded={expanded} />;
}
