/** Ctrl+R 历史搜索的纯函数辅助（匹配、循环选择、标题行格式化） */

/**
 * 返回匹配 query 的历史条目下标（不区分大小写，子串匹配），最新的在前。
 * query 为空时返回所有条目（最新的在前）。
 */
export function historyMatches(history: readonly string[], query: string): number[] {
  const q = query.toLowerCase();
  const out: number[] = [];
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i] ?? '';
    if (q === '' || entry.toLowerCase().includes(q)) out.push(i);
  }
  return out;
}

/** 在匹配数量内循环选择下标（支持负数/越界） */
export function wrapMatchIndex(count: number, index: number): number {
  if (count <= 0) return 0;
  return ((index % count) + count) % count;
}

/** 搜索标题行：`(reverse-i-search)\`query': match`，无匹配时显示占位文案 */
export function historySearchHeader(prefix: string, query: string, match: string | undefined, noMatch: string): string {
  return `${prefix}\`${query}': ${match ?? noMatch}`;
}
