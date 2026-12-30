import { compactedSummaryMessage, textOf, transcriptText } from '../core/messages.js';
import type { Message, Provider, Usage } from '../core/types.js';
import { addUsage, emptyUsage } from '../core/types.js';
import { estimateMessageTokens } from './context.js';

const SUMMARY_SYSTEM_PROMPT = [
  '你是一个对话摘要助手。请把下面的编码助手对话记录压缩成一份详细摘要，供后续继续工作使用。',
  '',
  '摘要要求：',
  '- 保留：用户的目标与要求、已做出的关键决定、已修改或创建的文件路径及改动要点、运行过的命令与结果（测试/构建成败）、遇到的问题与解决方式、尚未完成的事项。',
  '- 用条目式中文书写，具体到文件名、函数名、命令与错误信息。',
  '- 不要遗漏用户的最新要求；不要编造对话中没有的内容。',
  '- 直接输出摘要正文，不要任何前后缀。',
].join('\n');

export interface CompactionOptions {
  messages: Message[];
  provider: Provider;
  model: string;
  contextWindow: number;
  instructions?: string;
  signal?: AbortSignal;
  maxTokens?: number;
}

export interface CompactionResult {
  summary: string;
  kept: Message[];
  dropped: number;
  usage: Usage;
}

/** 从最新消息往前选出一段不超过预算的“尾巴”（保持消息边界） */
function selectTail(messages: Message[], budgetTokens: number): Message[] {
  const tail: Message[] = [];
  let total = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const t = estimateMessageTokens(messages[i]!);
    // 单条消息本身就超出预算：若它是最新消息则整条一起压缩掉，避免压缩后仍超阈值而反复触发
    if (t > budgetTokens) {
      if (tail.length === 0) return [];
      break;
    }
    if (tail.length > 0 && total + t > budgetTokens) break;
    tail.unshift(messages[i]!);
    total += t;
    if (total >= budgetTokens) break;
  }
  if (tail.length >= messages.length) return []; // 至少要压缩掉一部分
  // 不把孤立的 tool_result 留在尾巴开头：其对应的 tool_use 已被摘要掉会导致历史不合法
  while (tail.length > 0 && tail[0]!.role === 'user' && tail[0]!.content.some((b) => b.type === 'tool_result')) {
    tail.shift();
  }
  return tail;
}

export async function compactConversation(opts: CompactionOptions): Promise<CompactionResult> {
  const { messages, provider, model, contextWindow } = opts;
  if (messages.length <= 2) {
    throw new Error('对话太短，无需压缩。');
  }

  const tailBudget = Math.min(Math.floor(contextWindow * 0.15), 20000);
  const kept = selectTail(messages, tailBudget);
  const dropped = messages.length - kept.length;
  const toSummarize = messages.slice(0, dropped);

  let transcript = transcriptText(toSummarize, 1500);
  const MAX_TRANSCRIPT_CHARS = 300000;
  if (transcript.length > MAX_TRANSCRIPT_CHARS) {
    const headLen = Math.floor(MAX_TRANSCRIPT_CHARS * 0.6);
    const tailLen = Math.floor(MAX_TRANSCRIPT_CHARS * 0.4);
    transcript = `${transcript.slice(0, headLen)}\n\n…（中间部分因过长已省略）…\n\n${transcript.slice(transcript.length - tailLen)}`;
  }

  const instructionPart = opts.instructions?.trim() ? `\n\n用户的额外要求：${opts.instructions.trim()}` : '';
  const userText = `请摘要以下对话记录：\n\n${transcript}${instructionPart}`;

  let summary = '';
  let usage: Usage = emptyUsage();
  for await (const ev of provider.stream({
    model,
    system: SUMMARY_SYSTEM_PROMPT,
    messages: [{ role: 'user', content: [{ type: 'text', text: userText }] }],
    tools: [],
    maxTokens: opts.maxTokens ?? 4096,
    signal: opts.signal,
  })) {
    if (ev.type === 'text_delta') summary += ev.text;
    else if (ev.type === 'done') {
      usage = addUsage(usage, ev.usage);
      if (!summary.trim()) summary = textOf(ev.message);
    }
  }

  summary = summary.trim();
  if (!summary) throw new Error('摘要模型返回了空内容。');
  return { summary, kept, dropped, usage };
}

export { compactedSummaryMessage };
