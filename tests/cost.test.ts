import { describe, expect, it } from 'vitest';
import {
  cacheHitRatio,
  estimateCost,
  formatMoney,
  lookupPricing,
  MODEL_PRICING,
  normalizeModelKey,
  pricingCurrency,
} from '../src/agent/cost.js';

describe('cost / 单价表与模型键归一化', () => {
  it('normalizeModelKey 去空白、小写、去掉 [1m]/[128k] 后缀', () => {
    expect(normalizeModelKey('  DeepSeek-Flash  ')).toBe('deepseek-flash');
    expect(normalizeModelKey('deepseek-flash[1m]')).toBe('deepseek-flash');
    expect(normalizeModelKey('kimi-k2[128K]')).toBe('kimi-k2');
    expect(normalizeModelKey('glm-4.6[bogus]')).toBe('glm-4.6[bogus]');
  });

  it('lookupPricing 命中精确、大小写无关、前缀，未知返回 undefined', () => {
    expect(lookupPricing('deepseek-chat')).toBe(MODEL_PRICING['deepseek-chat']);
    expect(lookupPricing('DeepSeek-Chat')).toBe(MODEL_PRICING['deepseek-chat']);
    expect(lookupPricing('deepseek-chat[1m]')).toBe(MODEL_PRICING['deepseek-chat']);
    expect(lookupPricing('gpt-4o-2024-11-20')).toBe(MODEL_PRICING['gpt-4o']);
    expect(lookupPricing('unknown-model-xyz')).toBeUndefined();
  });

  it('pricingCurrency 跟随表内币种，未知模型按 USD', () => {
    expect(pricingCurrency('deepseek-flash')).toBe('CNY');
    expect(pricingCurrency('deepseek-chat')).toBe('USD');
    expect(pricingCurrency('unknown-model-xyz')).toBe('USD');
  });
});

describe('cost / 费用估算', () => {
  it('无缓存命中时按 input / output 计价', () => {
    const cost = estimateCost('deepseek-chat', { inputTokens: 1_000_000, outputTokens: 500_000 });
    expect(cost).toBeCloseTo(0.27 + 0.55, 6);
  });

  it('缓存命中部分按 cacheRead 单价计，未命中部分按 input', () => {
    // deepseek-flash: input 1 / cacheRead 0.02 / output 2
    const cost = estimateCost('deepseek-flash', {
      inputTokens: 1_000_000,
      outputTokens: 0,
      cacheReadTokens: 1_000_000,
    });
    expect(cost).toBeCloseTo(0.02, 6);

    const mixed = estimateCost('deepseek-flash', {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheReadTokens: 400_000,
    });
    // 0.6M * 1 + 0.4M * 0.02 + 1M * 2
    expect(mixed).toBeCloseTo(0.6 + 0.008 + 2, 6);
  });

  it('表内无 cacheRead 时命中部分按 input 计价', () => {
    const hit = estimateCost('deepseek-chat', {
      inputTokens: 1_000_000,
      outputTokens: 0,
      cacheReadTokens: 1_000_000,
    });
    expect(hit).toBeCloseTo(0.27, 6);
  });

  it('缓存命中数超过输入时被裁剪，不产生负费用', () => {
    const cost = estimateCost('deepseek-flash', {
      inputTokens: 100_000,
      outputTokens: 0,
      cacheReadTokens: 999_999_999,
    });
    expect(cost).toBeCloseTo(0.002, 6);
  });

  it('未知模型返回 undefined', () => {
    expect(estimateCost('unknown-model-xyz', { inputTokens: 1, outputTokens: 1 })).toBeUndefined();
  });

  it('负数 token 不会产生负费用', () => {
    const cost = estimateCost('deepseek-chat', { inputTokens: -1000, outputTokens: 0 });
    expect(cost).toBeCloseTo(0, 6);
  });
});

describe('cost / 缓存命中率', () => {
  it('按 inputTokens 计算并裁剪到 0–1', () => {
    expect(cacheHitRatio({ inputTokens: 0, outputTokens: 0 })).toBe(0);
    expect(cacheHitRatio({ inputTokens: 100, outputTokens: 0 })).toBe(0);
    expect(cacheHitRatio({ inputTokens: 100, outputTokens: 0, cacheReadTokens: 25 })).toBeCloseTo(0.25, 6);
    expect(cacheHitRatio({ inputTokens: 100, outputTokens: 0, cacheReadTokens: 500 })).toBe(1);
    expect(cacheHitRatio({ inputTokens: 100, outputTokens: 0, cacheReadTokens: -5 })).toBe(0);
  });
});

describe('cost / formatMoney', () => {
  it('按币种加符号，>=1 保留两位小数', () => {
    expect(formatMoney(112.654, 'USD')).toBe('$112.65');
    expect(formatMoney(1.2, 'CNY')).toBe('¥1.20');
    expect(formatMoney(0.9999, 'USD')).toBe('$1.00');
  });

  it('小额自动加位并去掉尾随零', () => {
    expect(formatMoney(0.015, 'CNY')).toBe('¥0.015');
    expect(formatMoney(0.01, 'USD')).toBe('$0.01');
    expect(formatMoney(0.000012, 'USD')).toBe('$0.00001');
    expect(formatMoney(0, 'USD')).toBe('$0.00');
    expect(formatMoney(0, 'CNY')).toBe('¥0.00');
  });

  it('非有限数值回退 0.00', () => {
    expect(formatMoney(Number.NaN, 'USD')).toBe('$0.00');
    expect(formatMoney(Number.POSITIVE_INFINITY, 'CNY')).toBe('¥0.00');
  });
});
