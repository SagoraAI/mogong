export interface PromptInputPlaceholderOptions {
  displayText: string;
  hasAtoms: boolean;
  placeholder?: string;
  /** 历史搜索模式下输入行展示的候选文本（存在时覆盖输入/占位符） */
  searchText?: string;
}

/** 计算输入框展示文本：历史搜索候选 > 当前输入 > placeholder */
export function usePromptInputPlaceholder({
  displayText,
  hasAtoms,
  placeholder,
  searchText,
}: PromptInputPlaceholderOptions): string {
  if (searchText !== undefined) return searchText;
  return hasAtoms ? displayText : (placeholder ?? '');
}
