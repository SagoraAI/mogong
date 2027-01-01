import { z } from 'zod';
import type { WebSearchSettings } from '../../config/settings.js';
import { defineTool, errResult, okResult } from '../types.js';

const SEARCH_TIMEOUT_MS = 20000;
const MAX_RESULT_CHARS = 15000;

const schema = z.object({
  query: z.string().min(1).describe('搜索关键词或问题'),
  maxResults: z.number().int().min(1).max(10).optional().describe('返回结果条数（1–10，默认取配置或 5）'),
});

export interface SearchResultItem {
  title: string;
  url: string;
  snippet: string;
}

type SearchProvider = 'tavily' | 'brave' | 'custom';

const DEFAULT_ENDPOINTS: Record<Exclude<SearchProvider, 'custom'>, string> = {
  tavily: 'https://api.tavily.com/search',
  brave: 'https://api.search.brave.com/res/v1/web/search',
};

const DEFAULT_KEY_ENV: Record<SearchProvider, string> = {
  tavily: 'TAVILY_API_KEY',
  brave: 'BRAVE_API_KEY',
  custom: 'MOGONG_WEB_SEARCH_KEY',
};

export function resolveSearchProvider(
  cfg: WebSearchSettings | undefined,
  env: NodeJS.ProcessEnv,
): { provider: SearchProvider; apiKey?: string; endpoint?: string } | { error: string } {
  const explicit = cfg?.provider;
  let provider: SearchProvider | undefined = explicit;
  if (!provider) {
    if (cfg?.endpoint) provider = 'custom';
    else if (env.TAVILY_API_KEY) provider = 'tavily';
    else if (env.BRAVE_API_KEY) provider = 'brave';
  }
  if (!provider) {
    return {
      error:
        '未配置 Web 搜索服务。可导出 TAVILY_API_KEY 或 BRAVE_API_KEY，或在 settings.json 设置 webSearch.provider / endpoint / apiKeyEnv。',
    };
  }
  if (provider !== 'tavily' && provider !== 'brave' && provider !== 'custom') {
    return { error: `未知的 webSearch.provider "${String(provider)}"（支持 tavily / brave / custom）。` };
  }
  const keyEnv = cfg?.apiKeyEnv || DEFAULT_KEY_ENV[provider];
  const apiKey = cfg?.apiKey || env[keyEnv] || (provider === 'custom' ? env.MOGONG_WEB_SEARCH_KEY : undefined);
  if (provider === 'custom') {
    if (!cfg?.endpoint) return { error: 'webSearch.provider 为 custom 时必须设置 webSearch.endpoint。' };
    return { provider, apiKey, endpoint: cfg.endpoint };
  }
  if (!apiKey) {
    return {
      error: `缺少搜索服务 API Key：请导出 ${keyEnv} 或在 settings.json 设置 webSearch.apiKey。`,
    };
  }
  return { provider, apiKey, endpoint: cfg?.endpoint || DEFAULT_ENDPOINTS[provider] };
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function parseItems(data: any): SearchResultItem[] {
  const list: unknown[] = Array.isArray(data)
    ? data
    : Array.isArray(data?.results)
      ? data.results
      : Array.isArray(data?.web?.results)
        ? data.web.results
        : [];
  const out: SearchResultItem[] = [];
  for (const raw of list) {
    const r = raw as Record<string, any>;
    if (!r || typeof r !== 'object') continue;
    const url = str(r.url) || str(r.link);
    if (!url) continue;
    const snippet = str(r.content) || str(r.snippet) || str(r.description) || str(r.text);
    out.push({ title: str(r.title) || url, url, snippet: snippet.replace(/\s+/g, ' ').trim() });
  }
  return out;
}

export function formatSearchResults(query: string, items: SearchResultItem[]): string {
  if (items.length === 0) return `没有找到与 "${query}" 相关的结果。`;
  const lines: string[] = [`搜索 "${query}" 的结果：`, ''];
  let total = lines.join('\n').length;
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!;
    const snippet = it.snippet.length > 500 ? `${it.snippet.slice(0, 497)}…` : it.snippet;
    const block = `${i + 1}. ${it.title}\n   ${it.url}${snippet ? `\n   ${snippet}` : ''}`;
    if (total + block.length > MAX_RESULT_CHARS) {
      lines.push(`…（结果过长，已截断，共 ${items.length} 条）`);
      break;
    }
    lines.push(block);
    total += block.length + 2;
  }
  return lines.join('\n');
}

async function runSearch(
  provider: SearchProvider,
  apiKey: string | undefined,
  endpoint: string,
  query: string,
  maxResults: number,
  fetchFn: typeof fetch,
  signal: AbortSignal,
): Promise<SearchResultItem[]> {
  let res: Response;
  if (provider === 'brave') {
    const url = new URL(endpoint);
    url.searchParams.set('q', query);
    url.searchParams.set('count', String(maxResults));
    res = await fetchFn(url.toString(), {
      method: 'GET',
      headers: {
        accept: 'application/json',
        'x-subscription-token': apiKey ?? '',
        'user-agent': 'mogong-cli/0.1 (+https://github.com/SagoraAI/mogong)',
      },
      signal,
    });
  } else if (provider === 'tavily') {
    res = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({ api_key: apiKey, query, max_results: maxResults, search_depth: 'basic' }),
      signal,
    });
  } else {
    res = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({ query, max_results: maxResults }),
      signal,
    });
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const snippet = text.replace(/\s+/g, ' ').trim().slice(0, 200);
    throw new Error(`HTTP ${res.status}${snippet ? `：${snippet}` : ''}`);
  }
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    throw new Error('搜索服务返回的不是合法 JSON');
  }
  return parseItems(data).slice(0, maxResults);
}

export const WebSearchTool = defineTool({
  name: 'WebSearch',
  description:
    '搜索互联网并返回每条结果的标题、URL 与摘要。需在配置中启用搜索服务（环境变量 TAVILY_API_KEY 或 BRAVE_API_KEY，或 settings.json 的 webSearch 配置）；需要读取具体网页正文时再用 WebFetch。',
  schema,
  readOnly: true,
  concurrencySafe: true,
  async execute({ query, maxResults }, ctx) {
    const env: NodeJS.ProcessEnv = { ...process.env, ...(ctx.settings.env ?? {}) };
    const resolved = resolveSearchProvider(ctx.settings.webSearch, env);
    if ('error' in resolved) return errResult(resolved.error);
    const limit = maxResults ?? ctx.settings.webSearch?.maxResults ?? 5;
    const fetchFn: typeof fetch = ctx.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SEARCH_TIMEOUT_MS);
    const onParentAbort = (): void => controller.abort();
    ctx.signal?.addEventListener('abort', onParentAbort, { once: true });
    try {
      const items = await runSearch(
        resolved.provider,
        resolved.apiKey,
        resolved.endpoint!,
        query,
        Math.max(1, Math.min(10, limit)),
        fetchFn,
        controller.signal,
      );
      return okResult(formatSearchResults(query, items));
    } catch (err) {
      if (controller.signal.aborted && !ctx.signal?.aborted) {
        return errResult(`Web 搜索超时（${SEARCH_TIMEOUT_MS} ms）。`);
      }
      if (ctx.signal?.aborted) return errResult('Web 搜索已中断（aborted）。');
      return errResult(`Web 搜索失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      clearTimeout(timer);
      ctx.signal?.removeEventListener('abort', onParentAbort);
    }
  },
  formatSummary: ({ query, maxResults }) => `${query}${maxResults ? ` (${maxResults})` : ''}`,
  getResource: ({ query }) => query,
});
