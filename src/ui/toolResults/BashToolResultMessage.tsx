import { ToolResultLines } from './ToolResultLines.js';

/** Bash 工具结果渲染（折叠 3 行预览 + ctrl+o 提示，展开完整输出） */
export function BashToolResultMessage({ output, expanded = false }: { output: string; expanded?: boolean }) {
  return <ToolResultLines output={output} expanded={expanded} />;
}
