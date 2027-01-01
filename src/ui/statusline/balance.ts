import { type Currency, formatMoney } from '../../agent/cost.js';
import type { StatusLineBalance } from './types.js';

export const DEFAULT_BALANCE_CACHE_SECONDS = 300;
export const DEFAULT_BALANCE_TIMEOUT_SECONDS = 5;
/** 查询失败后至少等这么久再试，避免每帧重试打爆接口 */
export const DEFAULT_BALANCE_RETRY_MS = 30_000;

function asCurrency(value: unknown): Currency | null {
  if (typeof value !== 'string') return null;
  const upper = value.trim().toUpperCase();
  if (upper === 'CNY' || upper === 'RMB') return 'CNY';
  if (upper === 'USD') return 'USD';
  return null;
}

function parseAmount(entry: Record<string, unknown>): number | null {
  for (const key of ['total_balance', 'totalBalance', 'balance', 'total']) {
    const raw = entry[key];
    const num = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : Number.NaN;
    if (Number.isFinite(num)) return num;
  }
  return null;
}

/**
 * 解析余额接口响应：`{ balance_infos: [{ currency, total_balance }] }`
 * （DeepSeek `/user/balance` 的格式）。优先匹配请求的币种，否则取第一条可解析的记录。
 */
export function parseBalanceResponse(raw: unknown, currency: Currency): { currency: Currency; total: number } | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const infos = (raw as { balance_infos?: unknown }).balance_infos;
  if (!Array.isArray(infos)) return null;

  const entries: { currency: Currency; total: number }[] = [];
  for (const item of infos) {
    if (typeof item !== 'object' || item === null) continue;
    const rec = item as Record<string, unknown>;
    const cur = asCurrency(rec.currency);
    const total = parseAmount(rec);
    if (cur && total !== null) entries.push({ currency: cur, total });
  }
  return entries.find((e) => e.currency === currency) ?? entries[0] ?? null;
}

export interface BalanceFetcherOptions {
  apiUrl: string;
  currency: Currency;
  apiKey?: string;
  cacheSeconds?: number;
  timeoutSeconds?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/** 带缓存的余额查询：命中缓存期间不发请求；失败后保留旧值并按退避重试 */
export class BalanceFetcher {
  private current: StatusLineBalance | null = null;
  private nextAttemptAt = 0;
  private inFlight: Promise<StatusLineBalance | null> | null = null;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly cacheMs: number;
  private readonly timeoutMs: number;

  constructor(private readonly opts: BalanceFetcherOptions) {
    this.fetchImpl = opts.fetchImpl ?? ((...args) => fetch(...args));
    this.now = opts.now ?? (() => Date.now());
    this.cacheMs = Math.max(0, (opts.cacheSeconds ?? DEFAULT_BALANCE_CACHE_SECONDS) * 1000);
    this.timeoutMs = Math.max(1, (opts.timeoutSeconds ?? DEFAULT_BALANCE_TIMEOUT_SECONDS) * 1000);
  }

  get balance(): StatusLineBalance | null {
    return this.current;
  }

  /** 当前是否该发起一次查询（缓存过期 / 从未成功 / 已过退避期） */
  isStale(now: number = this.now()): boolean {
    if (this.inFlight) return false;
    if (now < this.nextAttemptAt) return false;
    if (!this.current) return true;
    return now - this.current.updatedAt >= this.cacheMs;
  }

  /** 查询一次；失败时抛错（保留已有缓存值），调用方决定如何提示 */
  async refresh(): Promise<StatusLineBalance | null> {
    if (this.inFlight) return this.inFlight;
    const run = this.fetchOnce().finally(() => {
      this.inFlight = null;
    });
    this.inFlight = run;
    return run;
  }

  private async fetchOnce(): Promise<StatusLineBalance | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (this.opts.apiKey) headers.Authorization = `Bearer ${this.opts.apiKey}`;
    try {
      const res = await this.fetchImpl(this.opts.apiUrl, { headers, signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const parsed = parseBalanceResponse(await res.json(), this.opts.currency);
      if (!parsed) throw new Error('响应缺少 balance_infos');
      const now = this.now();
      this.current = {
        currency: parsed.currency,
        total: parsed.total,
        text: formatMoney(parsed.total, parsed.currency),
        updatedAt: now,
      };
      this.nextAttemptAt = 0;
      return this.current;
    } catch (err) {
      this.nextAttemptAt = this.now() + DEFAULT_BALANCE_RETRY_MS;
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}
