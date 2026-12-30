import type { ContentBlock, Message, Role } from './types.js';

export function userMessage(text: string): Message {
  return { role: 'user', content: [{ type: 'text', text }] };
}

export function systemLikeMessage(text: string): Message {
  return { role: 'user', content: [{ type: 'text', text }] };
}

export function textMessage(role: Role, text: string): Message {
  return { role, content: [{ type: 'text', text }] };
}

export function toolResultBlock(toolUseId: string, content: string, isError = false): ContentBlock {
  return { type: 'tool_result', tool_use_id: toolUseId, content, is_error: isError || undefined };
}

export function textOf(msg: Message): string {
  return msg.content
    .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
    .map((b) => b.text)
    .join('');
}

export function thinkingOf(msg: Message): string {
  return msg.content
    .filter((b): b is Extract<ContentBlock, { type: 'thinking' }> => b.type === 'thinking')
    .map((b) => b.thinking)
    .join('\n');
}

export type ToolUseBlock = Extract<ContentBlock, { type: 'tool_use' }>;

export function toolUsesOf(msg: Message): ToolUseBlock[] {
  return msg.content.filter((b): b is ToolUseBlock => b.type === 'tool_use');
}

/** 把消息序列化成可读文本，用于摘要压缩。 */
export function transcriptText(messages: Message[], maxToolChars = 2000): string {
  const lines: string[] = [];
  messages.forEach((m, i) => {
    const parts: string[] = [];
    for (const b of m.content) {
      if (b.type === 'text') parts.push(b.text);
      else if (b.type === 'thinking') continue;
      else if (b.type === 'tool_use') {
        parts.push(`[调用工具 ${b.name}(${truncate(JSON.stringify(b.input), 500)})]`);
      } else if (b.type === 'tool_result') {
        const body = truncate(b.content, maxToolChars);
        parts.push(`[工具结果${b.is_error ? '（失败）' : ''}: ${body}]`);
      }
    }
    const label = m.role === 'user' ? '用户' : '助手';
    lines.push(`### 第 ${i + 1} 条 · ${label}\n${parts.join('\n')}`);
  });
  return lines.join('\n\n');
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return `${s.slice(0, max)}…（已截断，共 ${s.length} 字符）`;
}

/** 生成一条用于替代被压缩历史的 user 消息。 */
export function compactedSummaryMessage(summary: string): Message {
  return userMessage(
    [
      '此会话是从一段被压缩的历史中继续的（上下文窗口接近上限时由系统自动摘要）。',
      '以下是对先前对话的详细摘要：',
      '',
      '<summary>',
      summary.trim(),
      '</summary>',
      '',
      '请基于摘要中已有的结论继续工作，不要向用户复述摘要本身。',
    ].join('\n'),
  );
}
