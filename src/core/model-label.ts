/** 模型展示名：上下文窗口达到 1M 时追加 [1m] 展示后缀（仅展示，不影响实际请求的模型名） */
export function formatModelLabel(model: string, contextWindow: number, alias?: string): string {
  let base = model;
  if (!model.includes('[') && contextWindow >= 1_000_000) {
    const millions = Math.max(1, Math.round(contextWindow / 1_000_000));
    base = `${model}[${millions}m]`;
  }
  return alias ? `${alias} (${base})` : base;
}
