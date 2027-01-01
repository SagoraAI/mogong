import type { Currency } from '../../agent/cost.js';
import type { Usage } from '../../core/types.js';

/** 一组 usage 的展示统计（本轮或会话累计） */
export interface StatusLineUsageStats {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  /** 缓存命中率 0–1 */
  cacheHitRatio: number;
  /** 估算费用；模型未收录单价时为 null */
  cost: number | null;
  currency: Currency;
  /** 已按币种格式化的金额（如 `¥0.015`）；未知单价为 null */
  costText: string | null;
}

/** 账户余额（来自 statusLine.balance 接口） */
export interface StatusLineBalance {
  currency: Currency;
  total: number;
  /** 已格式化字符串，如 `¥12.34` */
  text: string;
  /** 取得该余额的时间（epoch ms） */
  updatedAt: number;
}

/** 传给 statusLine.command 的状态 JSON，也是内建 HUD 的渲染输入 */
export interface StatusLinePayload {
  version: string;
  provider: string;
  /** 原始模型名（用于单价表匹配） */
  model: string;
  /** 展示用模型名（可能带 `[1m]` 等后缀） */
  modelLabel: string;
  mode: string;
  notice: string | null;
  sessionId: string;
  busy: boolean;
  turn: StatusLineUsageStats;
  session: StatusLineUsageStats;
  context: { tokens: number; window: number; ratio: number };
  balance: StatusLineBalance | null;
}

/** 构造 payload 所需的运行时快照 */
export interface StatusLinePayloadInput {
  version: string;
  provider: string;
  model: string;
  modelLabel?: string;
  mode: string;
  notice?: string | null;
  sessionId: string;
  busy: boolean;
  turnUsage: Usage;
  sessionUsage: Usage;
  context: { tokens: number; window: number };
  balance?: StatusLineBalance | null;
}
