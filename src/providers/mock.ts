import fs from 'node:fs';
import type { MockTurnConfig, ProviderProfile } from '../config/settings.js';
import { ConfigError, errorMessage } from '../core/errors.js';
import type { ChatRequest, ContentBlock, Provider, StopReason, StreamEvent } from '../core/types.js';

export interface MockProviderOptions {
  id?: string;
  profile?: ProviderProfile;
  turns?: MockTurnConfig[];
}

function chunkText(text: string, size: number): string[] {
  const chars = Array.from(text);
  const out: string[] = [];
  for (let i = 0; i < chars.length; i += size) out.push(chars.slice(i, i + size).join(''));
  return out;
}

/**
 * 脚本化的假模型：按 turns 顺序逐轮返回预设的文本 / 思考 / 工具调用。
 * 脚本耗尽后重复最后一轮。用于端到端测试、离线演示与 CI。
 */
export class MockProvider implements Provider {
  readonly id: string;
  private readonly turns: MockTurnConfig[];
  private readonly profile: ProviderProfile;
  private index = 0;

  constructor(opts: MockProviderOptions = {}) {
    this.id = opts.id ?? 'mock';
    this.profile = opts.profile ?? {};
    let turns = opts.turns ?? this.profile.script;
    if (!turns && this.profile.scriptPath) {
      try {
        turns = JSON.parse(fs.readFileSync(this.profile.scriptPath, 'utf8')) as MockTurnConfig[];
      } catch (err) {
        throw new ConfigError(`无法读取 mock 脚本 ${this.profile.scriptPath}：${errorMessage(err)}`);
      }
    }
    if (!Array.isArray(turns) || turns.length === 0) {
      turns = [{ text: '（mock provider）未配置脚本：请在 profile.script 或 scriptPath 中提供应答回合。' }];
    }
    this.turns = turns;
  }

  get defaultModel(): string {
    return this.profile.model ?? 'mock';
  }

  async *stream(req: ChatRequest): AsyncGenerator<StreamEvent> {
    void req;
    const turn = this.turns[Math.min(this.index, this.turns.length - 1)] ?? { text: '' };
    this.index++;

    if (turn.thinking) {
      for (const piece of chunkText(turn.thinking, 24)) {
        yield { type: 'thinking_delta', text: piece };
      }
    }
    if (turn.text) {
      for (const piece of chunkText(turn.text, 12)) {
        yield { type: 'text_delta', text: piece };
      }
    }

    const content: ContentBlock[] = [];
    if (turn.thinking) content.push({ type: 'thinking', thinking: turn.thinking });
    if (turn.text) content.push({ type: 'text', text: turn.text });

    const uses = turn.toolUse ?? [];
    uses.forEach((use, i) => {
      content.push({
        type: 'tool_use',
        id: `call_mock_${this.index}_${i}`,
        name: use.name,
        input: use.input ?? {},
      });
    });
    for (const block of content) {
      if (block.type === 'tool_use') {
        yield { type: 'tool_use_start', id: block.id, name: block.name };
      }
    }

    const stopReason: StopReason = turn.stopReason ?? (uses.length > 0 ? 'tool_use' : 'end_turn');
    const outputText = (turn.text ?? '') + (turn.thinking ?? '');
    yield {
      type: 'done',
      message: { role: 'assistant', content },
      stopReason,
      usage: { inputTokens: 100, outputTokens: Math.max(1, Math.ceil(outputText.length / 4)) },
    };
  }
}
