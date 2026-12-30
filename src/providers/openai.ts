import type { ProviderProfile } from '../config/settings.js';
import { isLocalBaseUrl, resolveApiKey } from '../config/settings.js';
import { errorMessage, isAbortError, makeAbortError, ProviderError } from '../core/errors.js';
import type { ChatRequest, ContentBlock, Message, Provider, StopReason, StreamEvent, Usage } from '../core/types.js';
import { emptyUsage } from '../core/types.js';
import { parseSSE } from './sse.js';

export interface OpenAIProviderOptions {
  id: string;
  profile: ProviderProfile;
  fetchFn?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  /** 测试用：重试退避基数（毫秒），默认 500 */
  retryBaseDelayMs?: number;
}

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

function numberOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function readUsage(raw: unknown, prev: Usage): Usage {
  if (!raw || typeof raw !== 'object') return prev;
  const r = raw as Record<string, unknown>;
  const details = r.prompt_tokens_details as Record<string, unknown> | undefined;
  const input = numberOr(r.prompt_tokens ?? r.input_tokens, prev.inputTokens);
  const output = numberOr(r.completion_tokens ?? r.output_tokens, prev.outputTokens);
  const cacheRaw = details?.cached_tokens ?? r.prompt_cache_hit_tokens ?? prev.cacheReadTokens;
  const usage: Usage = { inputTokens: input, outputTokens: output };
  if (typeof cacheRaw === 'number' && cacheRaw > 0) usage.cacheReadTokens = cacheRaw;
  return usage;
}

/** 规范化消息 → OpenAI /chat/completions 消息数组 */
export function toOpenAIMessages(system: string, messages: Message[]): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  if (system.trim().length > 0) out.push({ role: 'system', content: system });

  for (const m of messages) {
    if (m.role === 'assistant') {
      const textParts = m.content
        .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
        .map((b) => b.text)
        .filter((t) => t.length > 0)
        .join('');
      const toolUses = m.content.filter((b): b is Extract<ContentBlock, { type: 'tool_use' }> => b.type === 'tool_use');
      if (textParts.length === 0 && toolUses.length === 0) continue;
      const msg: Record<string, unknown> = {
        role: 'assistant',
        content: textParts.length > 0 ? textParts : toolUses.length > 0 ? null : '',
      };
      if (toolUses.length > 0) {
        msg.tool_calls = toolUses.map((tu) => ({
          id: tu.id,
          type: 'function',
          function: { name: tu.name, arguments: JSON.stringify(tu.input ?? {}) },
        }));
      }
      out.push(msg);
    } else {
      const toolResults = m.content.filter(
        (b): b is Extract<ContentBlock, { type: 'tool_result' }> => b.type === 'tool_result',
      );
      const textParts = m.content
        .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
        .map((b) => b.text)
        .filter((t) => t.length > 0)
        .join('\n');
      for (const tr of toolResults) {
        out.push({ role: 'tool', tool_call_id: tr.tool_use_id, content: tr.content });
      }
      if (textParts.length > 0) out.push({ role: 'user', content: textParts });
      else if (toolResults.length === 0) out.push({ role: 'user', content: '(empty message)' });
    }
  }
  return out;
}

export function buildOpenAIRequestBody(req: ChatRequest, profile: ProviderProfile): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: req.model,
    messages: toOpenAIMessages(req.system, req.messages),
    stream: true,
  };
  if (profile.streamUsage !== false) body.stream_options = { include_usage: true };
  if (req.tools.length > 0) {
    body.tools = req.tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.inputSchema },
    }));
  }
  if (typeof req.maxTokens === 'number' && req.maxTokens > 0) {
    body[profile.maxTokensField ?? 'max_tokens'] = req.maxTokens;
  }
  if (typeof req.temperature === 'number') body.temperature = req.temperature;
  if (profile.extraBody) Object.assign(body, profile.extraBody);
  return body;
}

export function mapFinishReason(finish: string | null | undefined, hasTools: boolean): StopReason {
  switch (finish) {
    case 'stop':
      return hasTools ? 'tool_use' : 'end_turn';
    case 'tool_calls':
    case 'function_call':
      return 'tool_use';
    case 'length':
    case 'max_tokens':
      return 'max_tokens';
    case 'content_filter':
      return 'refusal';
    default:
      return hasTools ? 'tool_use' : 'end_turn';
  }
}

export function describeHttpError(status: number, bodyText: string, providerId: string, model?: string): string {
  const snippet = bodyText.replace(/\s+/g, ' ').trim().slice(0, 400);
  const detail = snippet ? ` 接口返回：${snippet}` : '';
  if (status === 401 || status === 403) {
    return `[${providerId}] 鉴权失败（HTTP ${status}）：请检查 API Key 是否正确、是否有权限访问模型 "${model ?? ''}"。${detail}`;
  }
  if (status === 404) {
    return `[${providerId}] 接口或模型不存在（HTTP 404）：请检查 baseUrl 与模型名 "${model ?? ''}"。${detail}`;
  }
  if (status === 429) {
    return `[${providerId}] 请求限流或额度不足（HTTP 429）：请稍后重试或检查账户配额。${detail}`;
  }
  if (status === 400) {
    return `[${providerId}] 请求被拒绝（HTTP 400）：可能是模型名、参数或上下文长度不被支持。${detail}`;
  }
  if (status >= 500) {
    return `[${providerId}] 服务端错误（HTTP ${status}）：请稍后重试。${detail}`;
  }
  return `[${providerId}] 请求失败（HTTP ${status}）。${detail}`;
}

interface ToolAccumulator {
  id: string;
  name: string;
  args: string;
  started: boolean;
}

/** OpenAI 兼容协议适配器（覆盖 OpenAI、DeepSeek、Qwen、GLM、Kimi、MiniMax、SiliconFlow、OpenRouter、Ollama /v1 等） */
export class OpenAICompatibleProvider implements Provider {
  readonly id: string;
  private readonly profile: ProviderProfile;
  private readonly fetchFn: typeof fetch;
  private readonly env: NodeJS.ProcessEnv;
  private readonly retryBaseDelayMs: number;

  constructor(opts: OpenAIProviderOptions) {
    this.id = opts.id;
    this.profile = opts.profile;
    this.fetchFn = opts.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.env = opts.env ?? process.env;
    this.retryBaseDelayMs = opts.retryBaseDelayMs ?? 500;
  }

  get defaultModel(): string {
    return this.profile.model ?? '';
  }

  async *stream(req: ChatRequest): AsyncGenerator<StreamEvent> {
    const profile = this.profile;
    const baseUrl = (profile.baseUrl ?? 'https://api.openai.com/v1').replace(/\/+$/, '');
    const url = `${baseUrl}/chat/completions`;
    const apiKey = resolveApiKey(profile, this.env);
    const type = profile.type ?? 'openai-compatible';

    if (!apiKey && type !== 'ollama' && !isLocalBaseUrl(baseUrl)) {
      const hint = profile.apiKeyEnv
        ? `导出环境变量 ${profile.apiKeyEnv}`
        : `在 settings.json 的 providers.${this.id}.apiKeyEnv 指定 Key 环境变量（或 apiKey）`;
      throw new ProviderError(
        `缺少 API Key：provider "${this.id}" 未配置密钥。请${hint}，或设置 MOGONG_API_KEY。`,
        401,
        false,
        this.id,
      );
    }

    const body = buildOpenAIRequestBody(req, profile);
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'text/event-stream',
      ...(profile.headers ?? {}),
    };
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;

    const res = await this.request(url, { method: 'POST', headers, body: JSON.stringify(body) }, req.signal);
    if (!res.ok) {
      let text = '';
      try {
        text = await res.text();
      } catch {
        /* ignore */
      }
      throw new ProviderError(
        describeHttpError(res.status, text, this.id, req.model),
        res.status,
        isRetryableStatus(res.status),
        this.id,
      );
    }
    if (!res.body) {
      throw new ProviderError(`[${this.id}] 模型服务返回了空响应体。`, undefined, false, this.id);
    }

    const content: ContentBlock[] = [];
    let text = '';
    let thinking = '';
    const toolAcc = new Map<number, ToolAccumulator>();
    let usage: Usage = emptyUsage();
    let finish: string | null = null;
    let sawChunk = false;

    try {
      for await (const sse of parseSSE(res.body, req.signal)) {
        const data = sse.data.trim();
        if (!data) continue;
        if (data === '[DONE]') break;

        let chunk: any;
        try {
          chunk = JSON.parse(data);
        } catch {
          continue; // 非 JSON 的心跳/噪声块直接忽略
        }
        sawChunk = true;

        if (chunk?.error) {
          const e = chunk.error;
          const msg = typeof e === 'string' ? e : (e.message ?? JSON.stringify(e));
          throw new ProviderError(`[${this.id}] 模型服务在流式响应中返回错误：${msg}`, undefined, false, this.id);
        }
        if (chunk?.usage) usage = readUsage(chunk.usage, usage);

        const choice = chunk?.choices?.[0];
        if (!choice) continue;
        const delta = choice.delta ?? choice.message ?? {};

        const reasoning =
          typeof delta.reasoning_content === 'string'
            ? delta.reasoning_content
            : typeof delta.reasoning === 'string'
              ? delta.reasoning
              : undefined;
        if (reasoning) {
          thinking += reasoning;
          yield { type: 'thinking_delta', text: reasoning };
        }

        if (typeof delta.content === 'string' && delta.content.length > 0) {
          text += delta.content;
          yield { type: 'text_delta', text: delta.content };
        } else if (Array.isArray(delta.content)) {
          for (const part of delta.content) {
            if (part && typeof part.text === 'string' && part.text.length > 0) {
              text += part.text;
              yield { type: 'text_delta', text: part.text };
            }
          }
        }

        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const idx: number = typeof tc?.index === 'number' ? tc.index : toolAcc.size;
            let acc = toolAcc.get(idx);
            if (!acc) {
              acc = { id: '', name: '', args: '', started: false };
              toolAcc.set(idx, acc);
            }
            if (typeof tc?.id === 'string' && tc.id) acc.id = tc.id;
            const fn = tc?.function ?? tc ?? {};
            if (typeof fn?.name === 'string' && fn.name) {
              if (!acc.name) acc.name = fn.name;
              else if (!acc.name.includes(fn.name)) acc.name += fn.name;
            }
            if (typeof fn?.arguments === 'string') acc.args += fn.arguments;
            else if (fn?.arguments && typeof fn.arguments === 'object') acc.args = JSON.stringify(fn.arguments);

            if (!acc.started && acc.name) {
              acc.started = true;
              if (!acc.id) acc.id = `call_${acc.name}_${Date.now().toString(36)}_${idx}`;
              yield { type: 'tool_use_start', id: acc.id, name: acc.name };
            }
          }
        }

        if (typeof choice.finish_reason === 'string') finish = choice.finish_reason;
      }
    } catch (err) {
      if (err instanceof ProviderError || isAbortError(err) || req.signal?.aborted) throw err;
      throw new ProviderError(`[${this.id}] 读取响应流失败：${errorMessage(err)}`, undefined, true, this.id);
    }

    if (!sawChunk) {
      throw new ProviderError(`[${this.id}] 模型服务返回了空响应（没有收到任何数据块）。`, undefined, false, this.id);
    }

    if (thinking) content.push({ type: 'thinking', thinking });
    if (text) content.push({ type: 'text', text });

    const ordered = [...toolAcc.entries()].sort((a, b) => a[0] - b[0]);
    for (const [idx, acc] of ordered) {
      if (!acc.name) continue;
      const id = acc.id || `call_${idx}`;
      if (!acc.id) acc.id = id;
      let input: Record<string, unknown> = {};
      let rawArguments: string | undefined;
      const rawArgs = acc.args.trim();
      if (rawArgs.length > 0) {
        try {
          const parsed: unknown = JSON.parse(rawArgs);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            input = parsed as Record<string, unknown>;
          } else {
            rawArguments = acc.args;
          }
        } catch {
          rawArguments = acc.args;
        }
      }
      const block: ContentBlock =
        rawArguments !== undefined
          ? { type: 'tool_use', id, name: acc.name, input, rawArguments }
          : { type: 'tool_use', id, name: acc.name, input };
      content.push(block);
      if (!acc.started) yield { type: 'tool_use_start', id, name: acc.name };
    }

    const hasTools = content.some((b) => b.type === 'tool_use');
    const stopReason = mapFinishReason(finish, hasTools);
    yield { type: 'done', message: { role: 'assistant', content }, stopReason, usage };
  }

  private async request(url: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
    const retries = 2;
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (signal?.aborted) throw makeAbortError();
      try {
        const res = await this.fetchFn(url, { ...init, signal });
        if (res.ok || !isRetryableStatus(res.status) || attempt === retries) return res;
        const retryAfter = parseRetryAfter(res.headers.get('retry-after'));
        try {
          await res.text();
        } catch {
          /* ignore */
        }
        await sleep(retryAfter ?? this.backoff(attempt), signal);
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) throw err;
        lastError = err;
        if (attempt === retries) break;
        await sleep(this.backoff(attempt), signal);
      }
    }
    throw new ProviderError(
      `[${this.id}] 无法连接到模型服务：${errorMessage(lastError)}（请检查网络与 baseUrl）`,
      undefined,
      true,
      this.id,
    );
  }

  private backoff(attempt: number): number {
    return Math.min(this.retryBaseDelayMs * 2 ** attempt, 8000) + Math.floor(Math.random() * 120);
  }
}
