import type { Usage } from '../core/types.js';

export interface ModelPricing {
  /** 美元 / 百万输入 token */
  input: number;
  /** 美元 / 百万输出 token */
  output: number;
}

/**
 * 常见模型参考单价（美元 / 百万 token）。
 * 价格随厂商调整，以下仅为估算参考；以各厂商官方定价为准，可自行修改此表。
 */
export const MODEL_PRICING: Record<string, ModelPricing> = {
  'deepseek-chat': { input: 0.27, output: 1.1 },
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

export function lookupPricing(model: string): ModelPricing | undefined {
  if (MODEL_PRICING[model]) return MODEL_PRICING[model];
  const lower = model.toLowerCase();
  for (const [key, price] of Object.entries(MODEL_PRICING)) {
    if (key.toLowerCase() === lower) return price;
  }
  for (const [key, price] of Object.entries(MODEL_PRICING)) {
    if (lower.startsWith(key.toLowerCase())) return price;
  }
  return undefined;
}

/** 估算费用（美元）；未知模型返回 undefined */
export function estimateCost(model: string, usage: Usage): number | undefined {
  const price = lookupPricing(model);
  if (!price) return undefined;
  return (usage.inputTokens / 1e6) * price.input + (usage.outputTokens / 1e6) * price.output;
}
