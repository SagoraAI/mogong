import { errorMessage, isAbortError, makeAbortError, ProviderError } from '../core/errors.js';

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(makeAbortError());
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(makeAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const secs = Number(value);
  if (Number.isFinite(secs)) return Math.min(Math.max(secs * 1000, 0), 30000);
  const date = Date.parse(value);
  if (!Number.isNaN(date)) return Math.min(Math.max(date - Date.now(), 0), 30000);
  return undefined;
}

function backoff(attempt: number): number {
  return Math.min(500 * 2 ** attempt, 8000) + Math.floor(Math.random() * 120);
}

export interface FetchRetryOptions {
  retries?: number;
}

/** 带重试的 fetch：429 / 408 / 409 / 5xx / 网络错误最多重试 retries 次，尊重 retry-after */
export async function fetchWithRetry(
  fetchFn: typeof fetch,
  providerId: string,
  url: string,
  init: RequestInit,
  signal?: AbortSignal,
  options: FetchRetryOptions = {},
): Promise<Response> {
  const retries = options.retries ?? 2;
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal?.aborted) throw makeAbortError();
    try {
      const res = await fetchFn(url, { ...init, signal });
      if (res.ok || !isRetryableStatus(res.status) || attempt === retries) return res;
      const retryAfter = parseRetryAfter(res.headers.get('retry-after'));
      try {
        await res.text();
      } catch {
        /* ignore */
      }
      await sleep(retryAfter ?? backoff(attempt), signal);
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) throw err;
      lastError = err;
      if (attempt === retries) break;
      await sleep(backoff(attempt), signal);
    }
  }
  throw new ProviderError(
    `[${providerId}] 无法连接到模型服务：${errorMessage(lastError)}（请检查网络与 baseUrl）`,
    undefined,
    true,
    providerId,
  );
}
