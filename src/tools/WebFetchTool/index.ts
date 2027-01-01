import { z } from 'zod';
import { defineTool, errResult, okResult } from '../types.js';

const MAX_CONTENT_CHARS = 50000;
const FETCH_TIMEOUT_MS = 30000;

const schema = z.object({
  url: z.string().describe('要抓取的 http/https URL'),
});

/** 将 HTML 粗略转换为可读纯文本 */
export function htmlToText(html: string): string {
  let s = html;
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  s = s.replace(/<(script|style|noscript|template|svg|iframe|head)[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
  s = s.replace(
    /<\/?(p|div|br|hr|li|ul|ol|tr|td|th|table|h[1-6]|section|article|header|footer|nav|main|aside|pre|blockquote|form|label|option|dt|dd)[^>]*>/gi,
    '\n',
  );
  s = s.replace(/<[^>]+>/g, ' ');
  s = s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      try {
        return String.fromCodePoint(parseInt(hex, 16));
      } catch {
        return '';
      }
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      try {
        return String.fromCodePoint(parseInt(dec, 10));
      } catch {
        return '';
      }
    });
  const lines = s.split('\n').map((l) => l.replace(/[ \t\f\v\r]+/g, ' ').trim());
  return lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export const WebFetchTool = defineTool({
  name: 'WebFetch',
  description:
    '抓取一个 http/https 网页并返回其文本内容（HTML 会转换为纯文本，最多 50000 字符，超时 30 秒）。返回的是原始页面内容，请自行从中提取所需信息。',
  schema,
  readOnly: true,
  async execute({ url }, ctx) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return errResult(`无效的 URL：${url}`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return errResult(`只支持 http/https URL，收到：${parsed.protocol}`);
    }

    const fetchFn: typeof fetch = ctx.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    const onParentAbort = (): void => controller.abort();
    ctx.signal?.addEventListener('abort', onParentAbort, { once: true });
    try {
      const res = await fetchFn(parsed.toString(), {
        method: 'GET',
        redirect: 'follow',
        headers: {
          'user-agent': 'mogong-cli/0.1 (+https://github.com/SagoraAI/mogong)',
          accept: 'text/html,application/xhtml+xml,application/json;q=0.9,text/plain;q=0.8,*/*;q=0.5',
        },
        signal: controller.signal,
      });
      if (!res.ok) {
        return errResult(`抓取失败：HTTP ${res.status} ${res.statusText}（${parsed.toString()}）`);
      }
      const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
      const raw = await res.text();
      let content = contentType.includes('html') ? htmlToText(raw) : raw.trim();
      if (content.length === 0) return okResult('（页面内容为空）');
      if (content.length > MAX_CONTENT_CHARS) {
        const original = content.length;
        content = `${content.slice(0, MAX_CONTENT_CHARS)}\n\n…（内容过长，已截断；原始长度 ${original} 字符）`;
      }
      return okResult(content);
    } catch (err) {
      if (controller.signal.aborted && !ctx.signal?.aborted) {
        return errResult(`抓取超时（${FETCH_TIMEOUT_MS} ms）：${parsed.toString()}`);
      }
      if (ctx.signal?.aborted) return errResult('抓取已中断（aborted）。');
      return errResult(`抓取失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      clearTimeout(timer);
      ctx.signal?.removeEventListener('abort', onParentAbort);
    }
  },
  formatSummary: ({ url }) => url,
  getResource: ({ url }) => url,
});
