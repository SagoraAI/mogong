import type { ProviderProfile } from '../config/settings.js';
import { errorMessage, isAbortError, ProviderError } from '../core/errors.js';
import type { ChatRequest, ContentBlock, Message, Provider, StopReason, StreamEvent, Usage } from '../core/types.js';
import { emptyUsage } from '../core/types.js';
import { fetchWithRetry } from './fetch-retry.js';

export interface OllamaNativeProviderOptions {
  id: string;
  profile: ProviderProfile;
  fetchFn?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}

/** 规范化消息 → Ollama 原生 /api/chat 消息（tool 消息通过 tool_name 关联工具名） */
export function toOllamaMessages(system: string, messages: Message[]): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  if (system.trim().length > 0) out.push({ role: 'system', content: system });
  const toolNames = new Map<string, string>();

  for (const m of messages) {
    if (m.role === 'assistant') {
      const text = m.content
        .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
        .map((b) => b.text)
        .join('');
      const toolUses = m.content.filter((b): b is Extract<ContentBlock, { type: 'tool_use' }> => b.type === 'tool_use');
      for (const tu of toolUses) toolNames.set(tu.id, tu.name);
      if (!text && toolUses.length === 0) continue;
      const msg: Record<string, unknown> = { role: 'assistant', content: text };
      if (toolUses.length > 0) {
        msg.tool_calls = toolUses.map((tu) => ({ function: { name: tu.name, arguments: tu.input ?? {} } }));
      }
      out.push(msg);
    } else {
      const results = m.content.filter(
        (b): b is Extract<ContentBlock, { type: 'tool_result' }> => b.type === 'tool_result',
      );
      const text = m.content
        .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
        .map((b) => b.text)
        .join('\n');
      for (const tr of results) {
        const msg: Record<string, unknown> = { role: 'tool', content: tr.content };
        const name = toolNames.get(tr.tool_use_id);
        if (name) msg.tool_name = name;
        out.push(msg);
      }
      if (text) out.push({ role: 'user', content: text });
      else if (results.length === 0) out.push({ role: 'user', content: '(empty message)' });
    }
  }
  return out;
}

export function buildOllamaRequestBody(req: ChatRequest, profile: ProviderProfile): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: req.model,
    messages: toOllamaMessages(req.system, req.messages),
    stream: true,
  };
  if (req.tools.length > 0) {
    body.tools = req.tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.inputSchema },
    }));
  }
  const options: Record<string, unknown> = {};
  if (typeof req.maxTokens === 'number' && req.maxTokens > 0) options.num_predict = req.maxTokens;
  if (typeof req.temperature === 'number') options.temperature = req.temperature;
  if (Object.keys(options).length > 0) body.options = options;
  if (profile.extraBody) Object.assign(body, profile.extraBody);
  return body;
}

function mapOllamaDoneReason(reason: string | undefined, hasTools: boolean): StopReason {
  if (reason === 'length') return 'max_tokens';
  return hasTools ? 'tool_use' : 'end_turn';
}

/** Ollama 原生 /api/chat 适配器（NDJSON 流式；`type: "ollama-native"`） */
export class OllamaNativeProvider implements Provider {
  readonly id: string;
  private readonly profile: ProviderProfile;
  private readonly fetchFn: typeof fetch;
  private readonly env: NodeJS.ProcessEnv;

  constructor(opts: OllamaNativeProviderOptions) {
    this.id = opts.id;
    this.profile = opts.profile;
    this.fetchFn = opts.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.env = opts.env ?? process.env;
  }

  get defaultModel(): string {
    return this.profile.model ?? '';
  }

  async *stream(req: ChatRequest): AsyncGenerator<StreamEvent> {
    const baseUrl = (this.profile.baseUrl ?? 'http://localhost:11434').replace(/\/+$/, '');
    const url = `${baseUrl}/api/chat`;
    const body = buildOllamaRequestBody(req, this.profile);
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/x-ndjson',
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
        `[${this.id}] 请求失败（HTTP ${res.status}）${snippet ? `：${snippet}` : ''}。请确认 Ollama 已启动（ollama serve）且模型 "${req.model}" 已拉取。`,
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
    let doneReason: string | undefined;
    let sawChunk = false;

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          buffer += decoder.decode();
          if (buffer.trim().length > 0) buffer += '\n';
        } else {
          buffer += decoder.decode(value, { stream: true });
        }

        for (let nl = buffer.indexOf('\n'); nl !== -1; nl = buffer.indexOf('\n')) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line) continue;
          let chunk: any;
          try {
            chunk = JSON.parse(line);
          } catch {
            continue;
          }
          sawChunk = true;
          if (chunk.error) {
            throw new ProviderError(
              `[${this.id}] Ollama 返回错误：${typeof chunk.error === 'string' ? chunk.error : JSON.stringify(chunk.error)}`,
              undefined,
              false,
              this.id,
            );
          }
          const msg = chunk.message ?? {};
          if (typeof msg.thinking === 'string' && msg.thinking) {
            thinking += msg.thinking;
            yield { type: 'thinking_delta', text: msg.thinking };
          }
          if (typeof msg.content === 'string' && msg.content) {
            text += msg.content;
            yield { type: 'text_delta', text: msg.content };
          }
          if (Array.isArray(msg.tool_calls)) {
            for (const tc of msg.tool_calls) {
              const fn = tc?.function ?? tc ?? {};
              const name = typeof fn.name === 'string' ? fn.name : '';
              if (!name) continue;
              let input: Record<string, unknown> = {};
              let rawArguments: string | undefined;
              const args = fn.arguments;
              if (typeof args === 'string') {
                try {
                  const parsed: unknown = JSON.parse(args);
                  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    input = parsed as Record<string, unknown>;
                  } else {
                    rawArguments = args;
                  }
                } catch {
                  rawArguments = args;
                }
              } else if (args && typeof args === 'object' && !Array.isArray(args)) {
                input = args as Record<string, unknown>;
              }
              const id = `call_ollama_${toolBlocks.length + 1}`;
              toolBlocks.push(
                rawArguments !== undefined
                  ? { type: 'tool_use', id, name, input, rawArguments }
                  : { type: 'tool_use', id, name, input },
              );
              yield { type: 'tool_use_start', id, name };
            }
          }
          if (chunk.done) {
            doneReason = typeof chunk.done_reason === 'string' ? chunk.done_reason : undefined;
            const pin = typeof chunk.prompt_eval_count === 'number' ? chunk.prompt_eval_count : 0;
            const pout = typeof chunk.eval_count === 'number' ? chunk.eval_count : 0;
            if (pin > 0 || pout > 0) usage = { inputTokens: pin, outputTokens: pout };
          }
        }
        if (done) break;
      }
    } catch (err) {
      if (err instanceof ProviderError || isAbortError(err) || req.signal?.aborted) throw err;
      throw new ProviderError(`[${this.id}] 读取响应流失败：${errorMessage(err)}`, undefined, true, this.id);
    } finally {
      try {
        reader.releaseLock();
      } catch {
        /* ignore */
      }
    }

    if (!sawChunk) {
      throw new ProviderError(`[${this.id}] Ollama 返回了空响应。`, undefined, false, this.id);
    }
    if (thinking) content.push({ type: 'thinking', thinking });
    if (text) content.push({ type: 'text', text });
    content.push(...toolBlocks);
    yield {
      type: 'done',
      message: { role: 'assistant', content },
      stopReason: mapOllamaDoneReason(doneReason, toolBlocks.length > 0),
      usage,
    };
  }
}
