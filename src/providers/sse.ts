import { makeAbortError } from '../core/errors.js';

export interface SSEMessage {
  event?: string;
  data: string;
}

/**
 * 通用 SSE（Server-Sent Events）解析器。
 * 处理：data/event 字段、`:` 注释行、\r\n、多行 data、无尾空行的流结尾、跨 chunk 的 UTF-8。
 */
export async function* parseSSE(body: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<SSEMessage> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let eventName: string | undefined;
  let dataLines: string[] = [];

  const feedLine = (rawLine: string): SSEMessage | null => {
    let line = rawLine;
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (line === '') {
      if (dataLines.length > 0) {
        const msg: SSEMessage = { data: dataLines.join('\n') };
        if (eventName !== undefined) msg.event = eventName;
        dataLines = [];
        eventName = undefined;
        return msg;
      }
      eventName = undefined;
      return null;
    }
    if (line.startsWith(':')) return null; // 注释 / 心跳
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') dataLines.push(value);
    else if (field === 'event') eventName = value;
    // 忽略 id / retry 字段
    return null;
  };

  try {
    while (true) {
      if (signal?.aborted) throw makeAbortError();
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      for (let newlineIdx = buffer.indexOf('\n'); newlineIdx !== -1; newlineIdx = buffer.indexOf('\n')) {
        const rawLine = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        const msg = feedLine(rawLine);
        if (msg) yield msg;
      }
    }
    buffer += decoder.decode();
    if (buffer.length > 0) {
      const msg = feedLine(buffer);
      buffer = '';
      if (msg) yield msg;
    }
    // 流结束时冲刷尚未以空行收尾的事件
    const tail = feedLine('');
    if (tail) yield tail;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }
}
