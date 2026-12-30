import { describe, expect, it } from 'vitest';
import type { ProviderError } from '../src/core/errors.js';
import type { ChatRequest, StreamEvent } from '../src/core/types.js';
import { buildGeminiBody, GeminiProvider } from '../src/providers/gemini.js';
import { createProvider } from '../src/providers/index.js';
import { buildOllamaRequestBody, OllamaNativeProvider, toOllamaMessages } from '../src/providers/ollama.js';

const enc = new TextEncoder();

function streamFrom(chunks: string[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(enc.encode(c));
      controller.close();
    },
  });
}

async function collect(
  provider: { stream(req: ChatRequest): AsyncIterable<StreamEvent> },
  req: ChatRequest,
): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const ev of provider.stream(req)) out.push(ev);
  return out;
}

const baseReq: ChatRequest = {
  model: 'test-model',
  system: '你是助手',
  messages: [
    { role: 'user', content: [{ type: 'text', text: '读一下 a.txt' }] },
    {
      role: 'assistant',
      content: [
        { type: 'text', text: '好的' },
        { type: 'tool_use', id: 'call_1', name: 'Read', input: { file_path: 'a.txt' } },
      ],
    },
    {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'call_1', content: '内容' },
        { type: 'text', text: '继续' },
      ],
    },
  ],
  tools: [
    {
      name: 'Read',
      description: '读文件',
      inputSchema: { type: 'object', properties: { file_path: { type: 'string' } } },
    },
  ],
  maxTokens: 256,
  temperature: 0.2,
};

describe('Ollama 原生适配器（/api/chat）', () => {
  it('消息映射：assistant tool_calls 与 tool 消息（tool_name 关联）', () => {
    const msgs = toOllamaMessages('sys', baseReq.messages);
    expect(msgs[0]).toEqual({ role: 'system', content: 'sys' });
    expect(msgs[1]).toEqual({ role: 'user', content: '读一下 a.txt' });
    expect(msgs[2]).toEqual({
      role: 'assistant',
      content: '好的',
      tool_calls: [{ function: { name: 'Read', arguments: { file_path: 'a.txt' } } }],
    });
    expect(msgs[3]).toEqual({ role: 'tool', content: '内容', tool_name: 'Read' });
    expect(msgs[4]).toEqual({ role: 'user', content: '继续' });
  });

  it('请求体与 NDJSON 流式解析（文本 + thinking + 对象参数 tool_calls + usage）', async () => {
    let captured: { url: string; body: any } | null = null;
    const fetchFn: typeof fetch = async (input, init) => {
      captured = { url: String(input), body: JSON.parse(String(init?.body)) };
      return new Response(
        streamFrom([
          '{"message":{"role":"assistant","thinking":"先想","content":"你"},"done":false}\n',
          '{"message":{"role":"assistant","content":"好"},"done":false}\n',
          '{"message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":"Read","arguments":{"file_path":"a.txt"}}}]},"done":false}\n',
          '{"done":true,"done_reason":"stop","prompt_eval_count":20,"eval_count":7}\n',
        ]),
        { status: 200, headers: { 'content-type': 'application/x-ndjson' } },
      );
    };
    const provider = new OllamaNativeProvider({ id: 'local', profile: { type: 'ollama-native' }, fetchFn });
    const events = await collect(provider, baseReq);

    expect(captured!.url).toBe('http://localhost:11434/api/chat');
    expect(captured!.body.model).toBe('test-model');
    expect(captured!.body.stream).toBe(true);
    expect(captured!.body.options).toEqual({ num_predict: 256, temperature: 0.2 });
    expect(captured!.body.tools[0]).toEqual({
      type: 'function',
      function: { name: 'Read', description: '读文件', parameters: baseReq.tools[0]!.inputSchema },
    });

    expect(events.filter((e) => e.type === 'thinking_delta')).toEqual([{ type: 'thinking_delta', text: '先想' }]);
    expect(events.filter((e) => e.type === 'text_delta').map((e) => (e as { text: string }).text)).toEqual([
      '你',
      '好',
    ]);
    expect(events.filter((e) => e.type === 'tool_use_start')).toEqual([
      { type: 'tool_use_start', id: 'call_ollama_1', name: 'Read' },
    ]);
    const done = events[events.length - 1]!;
    if (done.type !== 'done') throw new Error('expected done');
    expect(done.stopReason).toBe('tool_use');
    expect(done.usage).toEqual({ inputTokens: 20, outputTokens: 7 });
    expect(done.message.content).toEqual([
      { type: 'thinking', thinking: '先想' },
      { type: 'text', text: '你好' },
      { type: 'tool_use', id: 'call_ollama_1', name: 'Read', input: { file_path: 'a.txt' } },
    ]);
  });

  it('HTTP 错误给出可读提示；buildOllamaRequestBody 支持 extraBody', async () => {
    const fetchFn: typeof fetch = async () => new Response('model not found', { status: 404 });
    const provider = new OllamaNativeProvider({ id: 'local', profile: { type: 'ollama-native' }, fetchFn });
    await expect(collect(provider, baseReq)).rejects.toMatchObject({ name: 'ProviderError', status: 404 });
    try {
      await collect(provider, baseReq);
    } catch (err) {
      expect((err as ProviderError).message).toContain('ollama serve');
      expect((err as ProviderError).message).toContain('model not found');
    }
    const body = buildOllamaRequestBody(
      { ...baseReq, tools: [], maxTokens: undefined, temperature: undefined },
      { extraBody: { keep_alive: '10m' } },
    );
    expect(body.keep_alive).toBe('10m');
    expect(body.options).toBeUndefined();
    expect(body.tools).toBeUndefined();
  });
});

describe('Gemini 原生适配器（generateContent）', () => {
  it('请求体映射：contents / systemInstruction / functionDeclarations / functionResponse', () => {
    const body = buildGeminiBody(baseReq, { extraBody: { safetySettings: [] } }) as any;
    expect(body.systemInstruction).toEqual({ parts: [{ text: '你是助手' }] });
    expect(body.contents).toEqual([
      { role: 'user', parts: [{ text: '读一下 a.txt' }] },
      { role: 'model', parts: [{ text: '好的' }, { functionCall: { name: 'Read', args: { file_path: 'a.txt' } } }] },
      {
        role: 'user',
        parts: [{ functionResponse: { name: 'Read', response: { result: '内容' } } }, { text: '继续' }],
      },
    ]);
    expect(body.tools).toEqual([
      { functionDeclarations: [{ name: 'Read', description: '读文件', parameters: baseReq.tools[0]!.inputSchema }] },
    ]);
    expect(body.generationConfig).toEqual({ maxOutputTokens: 256, temperature: 0.2 });
    expect(body.safetySettings).toEqual([]);
  });

  it('SSE 流式解析：文本 / thought / functionCall / finishReason / usageMetadata', async () => {
    let captured: { url: string; headers: Record<string, string>; body: any } | null = null;
    const fetchFn: typeof fetch = async (input, init) => {
      captured = {
        url: String(input),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: JSON.parse(String(init?.body)),
      };
      const sse = (obj: unknown): string => `data: ${JSON.stringify(obj)}\n\n`;
      return new Response(
        streamFrom([
          sse({ candidates: [{ content: { role: 'model', parts: [{ text: '思考中', thought: true }] } }] }),
          sse({
            candidates: [{ content: { role: 'model', parts: [{ text: '你好' }] } }],
            usageMetadata: { promptTokenCount: 30, candidatesTokenCount: 5 },
          }),
          sse({
            candidates: [
              {
                content: { role: 'model', parts: [{ functionCall: { name: 'Read', args: { file_path: 'a.txt' } } }] },
                finishReason: 'STOP',
              },
            ],
            usageMetadata: { promptTokenCount: 30, candidatesTokenCount: 9, thoughtsTokenCount: 4 },
          }),
        ]),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    };
    const provider = new GeminiProvider({
      id: 'gemini',
      profile: { type: 'gemini' },
      fetchFn,
      env: { GEMINI_API_KEY: 'g-key' },
    });
    const events = await collect(provider, { ...baseReq, model: 'gemini-2.5-pro' });

    expect(captured!.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse',
    );
    expect(captured!.headers['x-goog-api-key']).toBe('g-key');
    expect(captured!.body.contents).toHaveLength(3);

    expect(events.filter((e) => e.type === 'thinking_delta')).toEqual([{ type: 'thinking_delta', text: '思考中' }]);
    expect(events.filter((e) => e.type === 'text_delta')).toEqual([{ type: 'text_delta', text: '你好' }]);
    expect(events.filter((e) => e.type === 'tool_use_start')).toEqual([
      { type: 'tool_use_start', id: 'call_gemini_1', name: 'Read' },
    ]);
    const done = events[events.length - 1]!;
    if (done.type !== 'done') throw new Error('expected done');
    expect(done.stopReason).toBe('tool_use');
    expect(done.usage).toEqual({ inputTokens: 30, outputTokens: 13 });
    expect(done.message.content).toEqual([
      { type: 'thinking', thinking: '思考中' },
      { type: 'text', text: '你好' },
      { type: 'tool_use', id: 'call_gemini_1', name: 'Read', input: { file_path: 'a.txt' } },
    ]);
  });

  it('缺少 Key 时快速失败；createProvider 分发新类型', async () => {
    const fetchFn: typeof fetch = async () => {
      throw new Error('should not fetch');
    };
    const provider = new GeminiProvider({ id: 'gemini', profile: { type: 'gemini' }, fetchFn, env: {} });
    await expect(collect(provider, baseReq)).rejects.toThrow(/缺少 API Key/);

    expect(createProvider('gemini', { type: 'gemini' }, { env: {} })).toBeInstanceOf(GeminiProvider);
    expect(createProvider('local', { type: 'ollama-native' }, { env: {} })).toBeInstanceOf(OllamaNativeProvider);
  });
});
