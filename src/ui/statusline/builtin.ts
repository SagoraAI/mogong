import { t } from '../../i18n.js';
import type { StatusLinePayload } from './types.js';

/**
 * 内建 HUD 状态行（单行左对齐，超宽时由 StatusBar 在行尾截断）。
 * 顺序即优先级：版本 · 厂商/模型 · 模式（或有临时提示时显示提示）· 运行中标记 ·
 * 上下文占用 · 本轮费用 · 缓存命中 · 会话累计费用 · 余额 · 会话 id。
 * 模型未收录单价时不显示费用段；缓存命中在没有输入 token 时不显示；余额未配置时不显示。
 */
export function formatBuiltinStatusLine(payload: StatusLinePayload): string {
  const parts: string[] = [
    `✻ mogong v${payload.version}`,
    `${payload.provider}/${payload.modelLabel}`,
    payload.notice ?? payload.mode,
  ];
  if (payload.busy) parts.push(t('tui.runningEsc'));
  parts.push(`ctx ${Math.round(payload.context.ratio * 100)}%`);
  if (payload.turn.costText) parts.push(t('tui.statusTurnCost', { cost: payload.turn.costText }));
  if (payload.session.inputTokens > 0) {
    parts.push(t('tui.statusCacheHit', { pct: Math.round(payload.session.cacheHitRatio * 100) }));
  }
  if (payload.session.costText) parts.push(t('tui.statusSessionCost', { cost: payload.session.costText }));
  if (payload.balance) parts.push(t('tui.statusBalance', { amount: payload.balance.text }));
  parts.push(payload.sessionId);
  return parts.join(' · ');
}
