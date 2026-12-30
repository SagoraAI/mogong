/**
 * 核心类型：规范化的消息模型、流式事件与 Provider 接口。
 * 这些类型是厂商中立的——所有上层模块（Agent 循环、工具、会话）只依赖这里。
 */

export type Role = 'user' | 'assistant';

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; thinking: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown>; rawArguments?: string }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean };

export interface Message {
  role: Role;
  content: ContentBlock[];
}

export type StopReason = 'end_turn' | 'tool_use' | 'max_tokens' | 'stop_sequence' | 'refusal' | 'error';

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
}

export function emptyUsage(): Usage {
  return { inputTokens: 0, outputTokens: 0 };
}

export function addUsage(a: Usage, b: Usage): Usage {
  const out: Usage = {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
  };
  const cacheRead = (a.cacheReadTokens ?? 0) + (b.cacheReadTokens ?? 0);
  if (cacheRead > 0) out.cacheReadTokens = cacheRead;
  return out;
}

/** 发给模型的工具定义（JSON Schema 形式）。 */
export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** Provider 流式事件：文本/思考增量 + 最终组装好的 assistant 消息。 */
export type StreamEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'thinking_delta'; text: string }
  | { type: 'tool_use_start'; id: string; name: string }
  | { type: 'done'; message: Message; stopReason: StopReason; usage: Usage };

export interface ChatRequest {
  model: string;
  /** 系统提示（已拼好的完整文本）。 */
  system: string;
  messages: Message[];
  tools: ToolSpec[];
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
}

/** 模型后端适配器接口。新增一种协议 = 新增一个实现。 */
export interface Provider {
  readonly id: string;
  readonly defaultModel: string;
  stream(req: ChatRequest): AsyncIterable<StreamEvent>;
}
