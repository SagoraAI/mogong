import { cacheHitRatio, estimateCost, formatMoney, pricingCurrency } from '../../agent/cost.js';
import type { Usage } from '../../core/types.js';
import type { StatusLinePayload, StatusLinePayloadInput, StatusLineUsageStats } from './types.js';

/** 单组 usage → 展示统计（费用取负数为 0，避免脏数据产生负金额） */
export function usageStats(model: string, usage: Usage): StatusLineUsageStats {
  const cost = estimateCost(model, usage);
  const currency = pricingCurrency(model);
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.cacheReadTokens ?? 0,
    cacheHitRatio: cacheHitRatio(usage),
    cost: cost ?? null,
    currency,
    costText: cost === undefined ? null : formatMoney(cost, currency),
  };
}

export function buildStatusLinePayload(input: StatusLinePayloadInput): StatusLinePayload {
  const { tokens, window } = input.context;
  return {
    version: input.version,
    provider: input.provider,
    model: input.model,
    modelLabel: input.modelLabel ?? input.model,
    mode: input.mode,
    notice: input.notice ?? null,
    sessionId: input.sessionId,
    busy: input.busy,
    turn: usageStats(input.model, input.turnUsage),
    session: usageStats(input.model, input.sessionUsage),
    context: {
      tokens,
      window,
      ratio: window > 0 ? Math.max(0, Math.min(1, tokens / window)) : 0,
    },
    balance: input.balance ?? null,
  };
}
