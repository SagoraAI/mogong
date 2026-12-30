import { describe, expect, it } from 'vitest';
import type { Settings } from '../src/config/settings.js';
import { FileStateTracker } from '../src/tools/file-state.js';
import { TodoList, type ToolContext } from '../src/tools/types.js';
import { WebSearchTool } from '../src/tools/websearch.js';

interface Captured {
  url: string;
  init?: RequestInit;
}

function makeCtx(settings: Settings, fetchFn: typeof fetch): ToolContext {
  return {
    cwd: process.cwd(),
    sessionId: 's',
    settings,
    fileState: new FileStateTracker(),
    todos: new TodoList(),
    fetchFn,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('WebSearch 工具', () => {
  it('未配置搜索服务时给出可操作的错误', async () => {
    const ctx = makeCtx({ env: { TAVILY_API_KEY: '', BRAVE_API_KEY: '', MOGONG_WEB_SEARCH_KEY: '' } }, async () => {
      throw new Error('不应发起请求');
    });
    const res = await WebSearchTool.execute({ query: 'mogong' }, ctx);
    expect(res.isError).toBe(true);
    expect(res.content).toContain('TAVILY_API_KEY');
  });

  it('Tavily：POST 请求体与结果格式化', async () => {
    const calls: Captured[] = [];
    const fetchFn: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init });
      return jsonResponse({
        results: [
          { title: 'Mogong Docs', url: 'https://example.com/docs', content: '  一个终端编码   Agent  ' },
          { title: 'Second', url: 'https://example.com/2', content: 'other' },
        ],
      });
    };
    const ctx = makeCtx({ webSearch: { provider: 'tavily', apiKey: 'tv-key' } }, fetchFn);
    const res = await WebSearchTool.execute({ query: 'mogong agent' }, ctx);
    expect(res.isError).toBeFalsy();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://api.tavily.com/search');
    const body = JSON.parse(String(calls[0]!.init?.body));
    expect(body).toMatchObject({ api_key: 'tv-key', query: 'mogong agent', max_results: 5 });
    expect(res.content).toContain('1. Mogong Docs');
    expect(res.content).toContain('https://example.com/docs');
    expect(res.content).toContain('一个终端编码 Agent');
    expect(res.content).toContain('2. Second');
  });

  it('Brave：自动探测 BRAVE_API_KEY，GET 查询参数与鉴权头', async () => {
    const calls: Captured[] = [];
    const fetchFn: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init });
      return jsonResponse({
        web: { results: [{ title: 'Brave Result', url: 'https://brave.example/r', description: 'desc here' }] },
      });
    };
    const ctx = makeCtx({ env: { BRAVE_API_KEY: 'br-key', TAVILY_API_KEY: '' } }, fetchFn);
    const res = await WebSearchTool.execute({ query: 'deepseek', maxResults: 3 }, ctx);
    expect(res.isError).toBeFalsy();
    const u = new URL(calls[0]!.url);
    expect(u.origin + u.pathname).toBe('https://api.search.brave.com/res/v1/web/search');
    expect(u.searchParams.get('q')).toBe('deepseek');
    expect(u.searchParams.get('count')).toBe('3');
    const headers = calls[0]!.init?.headers as Record<string, string>;
    expect(headers['x-subscription-token']).toBe('br-key');
    expect(res.content).toContain('1. Brave Result');
    expect(res.content).toContain('desc here');
  });

  it('custom endpoint：Bearer 鉴权与自定义返回结构', async () => {
    const calls: Captured[] = [];
    const fetchFn: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init });
      return jsonResponse({
        results: [{ title: 'Self Hosted', url: 'https://self.example', snippet: 'local search' }],
      });
    };
    const ctx = makeCtx(
      {
        env: { MY_SEARCH_KEY: 'ck' },
        webSearch: {
          provider: 'custom',
          endpoint: 'http://127.0.0.1:9/search',
          apiKeyEnv: 'MY_SEARCH_KEY',
          maxResults: 2,
        },
      },
      fetchFn,
    );
    const res = await WebSearchTool.execute({ query: 'hello' }, ctx);
    expect(res.isError).toBeFalsy();
    expect(calls[0]!.url).toBe('http://127.0.0.1:9/search');
    const headers = calls[0]!.init?.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer ck');
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ query: 'hello', max_results: 2 });
    expect(res.content).toContain('Self Hosted');
    expect(res.content).toContain('local search');
  });

  it('HTTP 错误返回 isError 结果', async () => {
    const fetchFn: typeof fetch = async () => new Response('rate limited', { status: 429 });
    const ctx = makeCtx({ webSearch: { provider: 'tavily', apiKey: 'k' } }, fetchFn);
    const res = await WebSearchTool.execute({ query: 'x' }, ctx);
    expect(res.isError).toBe(true);
    expect(res.content).toContain('HTTP 429');
    expect(res.content).toContain('rate limited');
  });

  it('schema 校验 query 与 maxResults', () => {
    expect(WebSearchTool.validate({ query: '' }).ok).toBe(false);
    expect(WebSearchTool.validate({ query: 'x', maxResults: 99 }).ok).toBe(false);
    expect(WebSearchTool.validate({ query: 'x', maxResults: 3 })).toEqual({
      ok: true,
      value: { query: 'x', maxResults: 3 },
    });
  });
});
