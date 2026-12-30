import { describe, expect, it } from 'vitest';
import type { ProviderError } from '../src/core/errors.js';
import type { ChatRequest, StreamEvent } from '../src/core/types.js';
import { createProvider } from '../src/providers/index.js';
import { MockProvider } from '../src/providers/mock.js';
import {
  buildOpenAIRequestBody,
  mapFinishReason,
  OpenAICompatibleProvider,
  toOpenAIMessages,
} from '../src/providers/openai.js';
import { parseSSE } from '../src/providers/sse.js';

function streamFrom(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(c);
      controller.close();
    },
  });
}

function sseResponse(events: string[], status = 200): Response {
  const enc = new TextEncoder();
  return new Response(streamFrom(events.map((e) => enc.encode(e))), {
    status,
    headers: { 'content-type': 'text/event-stream' },
  });
}

async function collectSSE(chunks: Uint8Array[]): Promise<Array<{ event?: string; data: string }>> {
  const out: Array<{ event?: string; data: string }> = [];
  for await (const msg of parseSSE(streamFrom(chunks))) out.push(msg);
  return out;
}

async function collectEvents(
  provider: { stream(req: ChatRequest): AsyncIterable<StreamEvent> },
  req: ChatRequest,
): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const ev of provider.stream(req)) out.push(ev);
  return out;
}

function baseRequest(overrides: Partial<ChatRequest> = {}): ChatRequest {
  return {
    model: 'deepseek-chat',
    system: '你是助手',
    messages: [{ role: 'user', content: [{ type: 'text', text: '你好' }] }],
    tools: [
      {
        name: 'Read',
        description: '读取文件',
        inputSchema: { type: 'object', properties: { file_path: { type: 'string' } } },
      },
    ],
    maxTokens: 100,
    ...overrides,
  };
}

const enc = new TextEncoder();

describe('parseSSE', () => {
  it('解析基本事件流', async () => {
    const msgs = await collectSSE([
      enc.encode('data: {"a":1}\n\n'),
      enc.encode('data: {"b":2}\n\n'),
      enc.encode('data: [DONE]\n\n'),
    ]);
    expect(msgs.map((m) => m.data)).toEqual(['{"a":1}', '{"b":2}', '[DONE]']);
  });

  it('处理 CRLF、注释行、event 字段与多行 data', async () => {
    const msgs = await collectSSE([
      enc.encode(': keep-alive\r\n\r\nevent: message\r\ndata: line1\r\ndata: line2\r\n\r\n'),
    ]);
    expect(msgs).toEqual([{ event: 'message', data: 'line1\nline2' }]);
  });

  it('容忍分块与 UTF-8 多字节被切断', async () => {
    const raw = Buffer.from('data: {"text":"你好世界"}\n\n', 'utf8');
    // 在每个字节位置附近切块，确保多字节字符被拆开
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < raw.length; i += 3) chunks.push(new Uint8Array(raw.subarray(i, i + 3)));
    const msgs = await collectSSE(chunks);
    expect(msgs).toHaveLength(1);
    expect(JSON.parse(msgs[0]!.data).text).toBe('你好世界');
  });

  it('流结束时冲刷没有尾随空行的事件', async () => {
    const msgs = await collectSSE([enc.encode('data: {"last":true}')]);
    expect(msgs).toEqual([{ data: '{"last":true}' }]);
  });
});

describe('OpenAI 兼容适配器', () => {
  it('流式文本 + 思考 + 分片工具调用 + usage', async () => {
    let captured: { url: string; init: RequestInit } | null = null;
    const fetchFn: typeof fetch = async (input, init) => {
      captured = { url: String(input), init: init ?? {} };
      return sseResponse([
        'data: {"choices":[{"delta":{"reasoning_content":"先想一下"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"你好"}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"Read","arguments":"{\\"file_"}}]}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"path\\":\\"a.txt\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":5,"prompt_tokens_details":{"cached_tokens":3}}}\n\n',
        'data: [DONE]\n\n',
      ]);
    };
    const provider = new OpenAICompatibleProvider({
      id: 'deepseek',
      profile: { type: 'openai-compatible', baseUrl: 'https://api.deepseek.com/v1', apiKeyEnv: 'TEST_DS_KEY' },
      fetchFn,
      env: { TEST_DS_KEY: 'test-key' },
    });
    const events = await collectEvents(provider, baseRequest());

    // 请求检查
    expect(captured!.url).toBe('https://api.deepseek.com/v1/chat/completions');
    expect((captured!.init.headers as Record<string, string>).authorization).toBe('Bearer test-key');
    const body = JSON.parse(String(captured!.init.body));
    expect(body.model).toBe('deepseek-chat');
    expect(body.stream).toBe(true);
    expect(body.stream_options).toEqual({ include_usage: true });
    expect(body.max_tokens).toBe(100);
    expect(body.messages[0]).toEqual({ role: 'system', content: '你是助手' });
    expect(body.tools[0]).toEqual({
      type: 'function',
      function: {
        name: 'Read',
        description: '读取文件',
        parameters: { type: 'object', properties: { file_path: { type: 'string' } } },
      },
    });

    // 事件检查
    expect(events.some((e) => e.type === 'thinking_delta')).toBe(true);
    expect(events.some((e) => e.type === 'text_delta' && e.text === '你好')).toBe(true);
    const starts = events.filter((e) => e.type === 'tool_use_start');
    expect(starts).toEqual([{ type: 'tool_use_start', id: 'call_1', name: 'Read' }]);

    const done = events[events.length - 1]!;
    expect(done.type).toBe('done');
    if (done.type !== 'done') throw new Error('expected done');
    expect(done.stopReason).toBe('tool_use');
    expect(done.usage).toEqual({ inputTokens: 12, outputTokens: 5, cacheReadTokens: 3 });
    expect(done.message.content).toEqual([
      { type: 'thinking', thinking: '先想一下' },
      { type: 'text', text: '你好' },
      { type: 'tool_use', id: 'call_1', name: 'Read', input: { file_path: 'a.txt' } },
    ]);
  });

  it('工具参数不是合法 JSON 时记录 rawArguments 且不执行', async () => {
    const fetchFn: typeof fetch = async () =>
      sseResponse([
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_x","function":{"name":"Read","arguments":"{not json"}}]},"finish_reason":"tool_calls"}]}\n\n',
        'data: [DONE]\n\n',
      ]);
    const provider = new OpenAICompatibleProvider({
      id: 'deepseek',
      profile: { baseUrl: 'https://api.deepseek.com/v1' },
      fetchFn,
      env: { MOGONG_API_KEY: 'k' },
    });
    const events = await collectEvents(provider, baseRequest());
    const done = events[events.length - 1]!;
    if (done.type !== 'done') throw new Error('expected done');
    const toolUse = done.message.content.find((b) => b.type === 'tool_use');
    expect(toolUse).toMatchObject({
      type: 'tool_use',
      id: 'call_x',
      name: 'Read',
      input: {},
      rawArguments: '{not json',
    });
  });

  it('HTTP 401 不重试并给出可读错误', async () => {
    let calls = 0;
    const fetchFn: typeof fetch = async () => {
      calls++;
      return new Response('{"error":{"message":"invalid api key"}}', { status: 401 });
    };
    const provider = new OpenAICompatibleProvider({
      id: 'deepseek',
      profile: { baseUrl: 'https://api.deepseek.com/v1' },
      fetchFn,
      env: { MOGONG_API_KEY: 'bad' },
    });
    await expect(collectEvents(provider, baseRequest())).rejects.toMatchObject({ name: 'ProviderError', status: 401 });
    expect(calls).toBe(1);
    try {
      await collectEvents(provider, baseRequest());
    } catch (err) {
      expect((err as ProviderError).message).toContain('鉴权失败');
      expect((err as ProviderError).message).toContain('invalid api key');
    }
  });

  it('429 自动重试并成功', async () => {
    let calls = 0;
    const fetchFn: typeof fetch = async () => {
      calls++;
      if (calls < 3) return new Response('rate limited', { status: 429, headers: { 'retry-after': '0' } });
      return sseResponse([
        'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
        'data: [DONE]\n\n',
      ]);
    };
    const provider = new OpenAICompatibleProvider({
      id: 'deepseek',
      profile: { baseUrl: 'https://api.deepseek.com/v1' },
      fetchFn,
      env: { MOGONG_API_KEY: 'k' },
      retryBaseDelayMs: 1,
    });
    const events = await collectEvents(provider, baseRequest());
    expect(calls).toBe(3);
    const done = events[events.length - 1]!;
    if (done.type !== 'done') throw new Error('expected done');
    expect(done.stopReason).toBe('end_turn');
  });

  it('缺少 API Key 时快速失败（本地地址与 ollama 除外）', async () => {
    let called = false;
    const fetchFn: typeof fetch = async () => {
      called = true;
      return sseResponse([]);
    };
    const remote = new OpenAICompatibleProvider({
      id: 'deepseek',
      profile: { baseUrl: 'https://api.deepseek.com/v1', apiKeyEnv: 'MISSING_KEY' },
      fetchFn,
      env: {},
    });
    await expect(collectEvents(remote, baseRequest())).rejects.toThrow(/缺少 API Key/);
    expect(called).toBe(false);

    const local = createProvider(
      'ollama',
      { type: 'ollama', baseUrl: 'http://localhost:11434/v1' },
      { fetchFn, env: {} },
    );
    expect(local.id).toBe('ollama');
  });

  it('缺少 usage 时返回 0，由循环估算兜底', async () => {
    const fetchFn: typeof fetch = async () =>
      sseResponse(['data: {"choices":[{"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\n', 'data: [DONE]\n\n']);
    const provider = new OpenAICompatibleProvider({
      id: 'x',
      profile: { baseUrl: 'http://127.0.0.1:9999/v1' },
      fetchFn,
      env: {},
    });
    const events = await collectEvents(provider, baseRequest());
    const done = events[events.length - 1]!;
    if (done.type !== 'done') throw new Error('expected done');
    expect(done.usage).toEqual({ inputTokens: 0, outputTokens: 0 });
  });
});

describe('OpenAI 协议映射辅助', () => {
  it('toOpenAIMessages 映射 assistant tool_calls 与 tool 结果顺序', () => {
    const messages = toOpenAIMessages('sys', [
      { role: 'user', content: [{ type: 'text', text: '读文件' }] },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: '好的' },
          { type: 'tool_use', id: 'c1', name: 'Read', input: { file_path: 'a' } },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'c1', content: '内容' },
          { type: 'text', text: '继续' },
        ],
      },
    ]);
    expect(messages[0]).toEqual({ role: 'system', content: 'sys' });
    expect(messages[1]).toEqual({ role: 'user', content: '读文件' });
    expect(messages[2]).toEqual({
      role: 'assistant',
      content: '好的',
      tool_calls: [{ id: 'c1', type: 'function', function: { name: 'Read', arguments: '{"file_path":"a"}' } }],
    });
    expect(messages[3]).toEqual({ role: 'tool', tool_call_id: 'c1', content: '内容' });
    expect(messages[4]).toEqual({ role: 'user', content: '继续' });
  });

  it('buildOpenAIRequestBody 支持 maxTokensField、extraBody、streamUsage=false 与无工具', () => {
    const req = baseRequest({ tools: [] });
    const body = buildOpenAIRequestBody(req, {
      maxTokensField: 'max_completion_tokens',
      streamUsage: false,
      extraBody: { enable_thinking: false, model: 'override-model' },
    });
    expect(body.stream_options).toBeUndefined();
    expect(body.tools).toBeUndefined();
    expect(body.max_completion_tokens).toBe(100);
    expect(body.max_tokens).toBeUndefined();
    expect(body.enable_thinking).toBe(false);
    expect(body.model).toBe('override-model');
  });

  it('mapFinishReason 映射', () => {
    expect(mapFinishReason('stop', false)).toBe('end_turn');
    expect(mapFinishReason('stop', true)).toBe('tool_use');
    expect(mapFinishReason('tool_calls', true)).toBe('tool_use');
    expect(mapFinishReason('length', false)).toBe('max_tokens');
    expect(mapFinishReason('content_filter', false)).toBe('refusal');
    expect(mapFinishReason(null, false)).toBe('end_turn');
  });
});

describe('MockProvider 与 createProvider', () => {
  it('按脚本逐轮输出并可重复最后一轮', async () => {
    const mock = new MockProvider({
      turns: [
        { text: '第一轮', thinking: '思考', toolUse: [{ name: 'Read', input: { file_path: 'x' } }] },
        { text: '最后' },
      ],
    });
    const req = baseRequest();
    const first = await collectEvents(mock, req);
    const firstDone = first[first.length - 1]!;
    if (firstDone.type !== 'done') throw new Error('expected done');
    expect(firstDone.stopReason).toBe('tool_use');
    expect(firstDone.message.content.map((b) => b.type)).toEqual(['thinking', 'text', 'tool_use']);

    const second = await collectEvents(mock, req);
    const secondDone = second[second.length - 1]!;
    if (secondDone.type !== 'done') throw new Error('expected done');
    expect(secondDone.stopReason).toBe('end_turn');

    const third = await collectEvents(mock, req);
    const thirdDone = third[third.length - 1]!;
    if (thirdDone.type !== 'done') throw new Error('expected done');
    expect(thirdDone.message.content).toEqual([{ type: 'text', text: '最后' }]);
  });

  it('createProvider 分发与未知类型报错', () => {
    const mock = createProvider('mock', { type: 'mock' });
    expect(mock).toBeInstanceOf(MockProvider);
    expect(mock.defaultModel).toBe('mock');
    const compat = createProvider('custom', { type: 'openai-compatible', baseUrl: 'http://localhost:1/v1' });
    expect(compat.id).toBe('custom');
    expect(() => createProvider('weird', { type: 'anthropic' })).toThrow(/不支持的 provider 类型/);
  });
});
