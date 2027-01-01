import type { Usage } from '../core/types.js';

/** 计价币种（表内每条单价自带币种，默认 USD） */
export type Currency = 'USD' | 'CNY';

export interface ModelPricing {
  /** 输入（未命中缓存部分）/ 百万 token */
  input: number;
  /** 输出 / 百万 token */
  output: number;
  /** 缓存命中输入 / 百万 token（缺省时按 input 计价） */
  cacheRead?: number;
  /** 计价币种，缺省 'USD' */
  currency?: Currency;
}

/**
 * 常见模型参考单价（每百万 token，币种见各条 `currency`）。
 * 价格随厂商调整，以下仅为估算参考；以各厂商官方定价为准，可自行修改此表。
 */
export const MODEL_PRICING: Record<string, ModelPricing> = {
  'deepseek-chat': { input: 0.27, output: 1.1 },
  // DeepSeek 官方人民币价（https://api-docs.deepseek.com/quick_start/pricing，2026-06）
  'deepseek-flash': { input: 1, output: 2, cacheRead: 0.02, currency: 'CNY' },
  'deepseek-v4-flash': { input: 1, output: 2, cacheRead: 0.02, currency: 'CNY' },
  'deepseek-v4-pro': { input: 3, output: 6, cacheRead: 0.025, currency: 'CNY' },
  'deepseek-reasoner': { input: 0.55, output: 2.19 },
  'deepseek-ai/DeepSeek-V3': { input: 0.27, output: 1.1 },
  'glm-4.6': { input: 0.6, output: 2.2 },
  'glm-4.5': { input: 0.6, output: 2.2 },
  'kimi-k2-turbo-preview': { input: 0.6, output: 2.5 },
  'MiniMax-M2': { input: 0.3, output: 1.2 },
  'gpt-4o': { input: 2.5, output: 10.0 },
  'gpt-4o-mini': { input: 0.15, output: 0.6 },
  'gpt-4.1': { input: 2.0, output: 8.0 },
  'gpt-4.1-mini': { input: 0.4, output: 1.6 },
};

/** 去掉展示后缀：`deepseek-flash[1m]` → `deepseek-flash`；统一小写 */
export function normalizeModelKey(model: string): string {
  return model
    .trim()
    .toLowerCase()
    .replace(/\[[0-9]+[mk]\]$/i, '');
}

export function lookupPricing(model: string): ModelPricing | undefined {
  if (MODEL_PRICING[model]) return MODEL_PRICING[model];
  const lower = normalizeModelKey(model);
  for (const [key, price] of Object.entries(MODEL_PRICING)) {
    if (key.toLowerCase() === lower) return price;
  }
  for (const [key, price] of Object.entries(MODEL_PRICING)) {
    if (lower.startsWith(key.toLowerCase())) return price;
  }
  return undefined;
}

/** 该模型的计价币种；未知模型按 USD */
export function pricingCurrency(model: string): Currency {
  return lookupPricing(model)?.currency ?? 'USD';
}

/**
 * 估算费用（币种见 `pricingCurrency`）；未知模型返回 undefined。
 * `usage.inputTokens` 按厂商口径为「含缓存命中」的输入总量，命中部分按 `cacheRead` 单价计。
 */
export function estimateCost(model: string, usage: Usage): number | undefined {
  const price = lookupPricing(model);
  if (!price) return undefined;
  const input = Math.max(usage.inputTokens, 0);
  const cacheRead = Math.min(Math.max(usage.cacheReadTokens ?? 0, 0), input);
  const fresh = input - cacheRead;
  const cachePrice = price.cacheRead ?? price.input;
  const output = Math.max(usage.outputTokens, 0);
  return (fresh / 1e6) * price.input + (cacheRead / 1e6) * cachePrice + (output / 1e6) * price.output;
}

/** 缓存命中率（0–1）；无输入返回 0 */
export function cacheHitRatio(usage: Usage): number {
  if (usage.inputTokens <= 0) return 0;
  return Math.min(1, Math.max(0, (usage.cacheReadTokens ?? 0) / usage.inputTokens));
}

/** 金额格式化：`¥0.015` / `$112.65`；>=1 保留两位小数，小额自动加位并去尾随零 */
export function formatMoney(amount: number, currency: Currency = 'USD'): string {
  const symbol = currency === 'CNY' ? '¥' : '$';
  if (!Number.isFinite(amount)) return `${symbol}0.00`;
  if (amount === 0) return `${symbol}0.00`;
  const abs = Math.abs(amount);
  const digits = abs >= 0.01 ? 3 : 5;
  const rounded = Number(amount.toFixed(digits));
  if (Math.abs(rounded) >= 1) return `${symbol}${rounded.toFixed(2)}`;
  return `${symbol}${rounded.toFixed(digits).replace(/0+$/, '').replace(/\.$/, '')}`;
}
