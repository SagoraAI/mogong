import type { ProviderProfile } from '../config/settings.js';
import { resolveApiKey } from '../config/settings.js';
import { errorMessage, isAbortError, ProviderError } from '../core/errors.js';
import type { ChatRequest, ContentBlock, Provider, StopReason, StreamEvent, Usage } from '../core/types.js';
import { emptyUsage } from '../core/types.js';
import { fetchWithRetry } from './fetch-retry.js';
import { parseSSE } from './sse.js';

export interface GeminiProviderOptions {
  id: string;
  profile: ProviderProfile;
  fetchFn?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}

/** 规范化消息 → Gemini generateContent 请求体（contents / systemInstruction / tools / generationConfig） */
export function buildGeminiBody(req: ChatRequest, profile: ProviderProfile): Record<string, unknown> {
  const contents: Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }> = [];
  const toolNames = new Map<string, string>();

  for (const m of req.messages) {
    if (m.role === 'assistant') {
      const parts: Array<Record<string, unknown>> = [];
      for (const b of m.content) {
        if (b.type === 'text' && b.text) parts.push({ text: b.text });
        else if (b.type === 'tool_use') {
          toolNames.set(b.id, b.name);
          parts.push({ functionCall: { name: b.name, args: b.input ?? {} } });
        }
      }
      if (parts.length > 0) contents.push({ role: 'model', parts });
    } else {
      const parts: Array<Record<string, unknown>> = [];
      for (const b of m.content) {
        if (b.type === 'tool_result') {
          parts.push({
            functionResponse: {
              name: toolNames.get(b.tool_use_id) ?? 'unknown',
              response: { result: b.content },
            },
          });
        } else if (b.type === 'text' && b.text) {
          parts.push({ text: b.text });
        }
      }
      if (parts.length > 0) contents.push({ role: 'user', parts });
    }
  }

  const body: Record<string, unknown> = { contents };
  if (req.system.trim().length > 0) body.systemInstruction = { parts: [{ text: req.system }] };
  if (req.tools.length > 0) {
    body.tools = [
      {
        functionDeclarations: req.tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: t.inputSchema,
        })),
      },
    ];
  }
  const generationConfig: Record<string, unknown> = {};
  if (typeof req.maxTokens === 'number' && req.maxTokens > 0) generationConfig.maxOutputTokens = req.maxTokens;
  if (typeof req.temperature === 'number') generationConfig.temperature = req.temperature;
  if (Object.keys(generationConfig).length > 0) body.generationConfig = generationConfig;
  if (profile.extraBody) Object.assign(body, profile.extraBody);
  return body;
}

function mapGeminiFinishReason(reason: string | undefined, hasTools: boolean): StopReason {
  switch (reason) {
    case 'MAX_TOKENS':
      return 'max_tokens';
    case 'SAFETY':
    case 'RECITATION':
    case 'BLOCKLIST':
    case 'PROHIBITED_CONTENT':
    case 'SPII':
      return 'refusal';
    case 'STOP':
      return hasTools ? 'tool_use' : 'end_turn';
    default:
      return hasTools ? 'tool_use' : 'end_turn';
  }
}

/** Gemini 原生 generateContent（streamGenerateContent?alt=sse；`type: "gemini"`） */
export class GeminiProvider implements Provider {
  readonly id: string;
  private readonly profile: ProviderProfile;
  private readonly fetchFn: typeof fetch;
  private readonly env: NodeJS.ProcessEnv;

  constructor(opts: GeminiProviderOptions) {
    this.id = opts.id;
    this.profile = opts.profile;
    this.fetchFn = opts.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.env = opts.env ?? process.env;
  }

  get defaultModel(): string {
    return this.profile.model ?? '';
  }

  async *stream(req: ChatRequest): AsyncGenerator<StreamEvent> {
    const baseUrl = (this.profile.baseUrl ?? 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
    const apiKey = resolveApiKey(this.profile, this.env) ?? this.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new ProviderError(
        `缺少 API Key：provider "${this.id}" 未配置密钥。请导出环境变量 ${this.profile.apiKeyEnv ?? 'GEMINI_API_KEY'}，或设置 MOGONG_API_KEY。`,
        401,
        false,
        this.id,
      );
    }
    const url = `${baseUrl}/v1beta/models/${encodeURIComponent(req.model)}:streamGenerateContent?alt=sse`;
    const body = buildGeminiBody(req, this.profile);
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'text/event-stream',
      'x-goog-api-key': apiKey,
      ...(this.profile.headers ?? {}),
    };
    const res = await fetchWithRetry(
      this.fetchFn,
      this.id,
      url,
      { method: 'POST', headers, body: JSON.stringify(body) },
      req.signal,
    );
    if (!res.ok) {
      let text = '';
      try {
        text = await res.text();
      } catch {
        /* ignore */
      }
      const snippet = text.replace(/\s+/g, ' ').trim().slice(0, 400);
      throw new ProviderError(
        `[${this.id}] 请求失败（HTTP ${res.status}）：${snippet || '无响应内容'}（请检查模型名 "${req.model}" 与 API Key）`,
        res.status,
        false,
        this.id,
      );
    }
    if (!res.body) {
      throw new ProviderError(`[${this.id}] 模型服务返回了空响应体。`, undefined, false, this.id);
    }

    const content: ContentBlock[] = [];
    let text = '';
    let thinking = '';
    const toolBlocks: Array<Extract<ContentBlock, { type: 'tool_use' }>> = [];
    let usage: Usage = emptyUsage();
    let finish: string | undefined;
    let sawChunk = false;

    try {
      for await (const sse of parseSSE(res.body, req.signal)) {
        const data = sse.data.trim();
        if (!data || data === '[DONE]') continue;
        let chunk: any;
        try {
          chunk = JSON.parse(data);
        } catch {
          continue;
        }
        sawChunk = true;
        if (chunk.error) {
          throw new ProviderError(
            `[${this.id}] Gemini 返回错误：${chunk.error.message ?? JSON.stringify(chunk.error)}`,
            undefined,
            false,
            this.id,
          );
        }
        const um = chunk.usageMetadata;
        if (um && typeof um === 'object') {
          const input = typeof um.promptTokenCount === 'number' ? um.promptTokenCount : 0;
          const output =
            (typeof um.candidatesTokenCount === 'number' ? um.candidatesTokenCount : 0) +
            (typeof um.thoughtsTokenCount === 'number' ? um.thoughtsTokenCount : 0);
          if (input > 0 || output > 0) usage = { inputTokens: input, outputTokens: output };
        }
        const cand = chunk.candidates?.[0];
        if (!cand) continue;
        const parts: any[] = cand.content?.parts ?? [];
        for (const part of parts) {
          if (part?.thought === true && typeof part.text === 'string' && part.text) {
            thinking += part.text;
            yield { type: 'thinking_delta', text: part.text };
          } else if (typeof part?.text === 'string' && part.text) {
            text += part.text;
            yield { type: 'text_delta', text: part.text };
          } else if (part?.functionCall) {
            const fc = part.functionCall;
            const name = typeof fc.name === 'string' ? fc.name : '';
            if (!name) continue;
            const args =
              fc.args && typeof fc.args === 'object' && !Array.isArray(fc.args)
                ? (fc.args as Record<string, unknown>)
                : {};
            const id = `call_gemini_${toolBlocks.length + 1}`;
            toolBlocks.push({ type: 'tool_use', id, name, input: args });
            yield { type: 'tool_use_start', id, name };
          }
        }
        if (typeof cand.finishReason === 'string' && cand.finishReason) finish = cand.finishReason;
      }
    } catch (err) {
      if (err instanceof ProviderError || isAbortError(err) || req.signal?.aborted) throw err;
      throw new ProviderError(`[${this.id}] 读取响应流失败：${errorMessage(err)}`, undefined, true, this.id);
    }

    if (!sawChunk) {
      throw new ProviderError(`[${this.id}] Gemini 返回了空响应。`, undefined, false, this.id);
    }
    if (thinking) content.push({ type: 'thinking', thinking });
    if (text) content.push({ type: 'text', text });
    content.push(...toolBlocks);
    yield {
      type: 'done',
      message: { role: 'assistant', content },
      stopReason: mapGeminiFinishReason(finish, toolBlocks.length > 0),
      usage,
    };
  }
}
