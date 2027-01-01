import type { TodoItem } from '../../tools/types.js';

export type TranscriptItem =
  | { id: number; kind: 'user'; text: string }
  | {
      id: number;
      kind: 'assistant';
      text: string;
      thinking?: string /** 该条思考阶段耗时（毫秒，用于回合摘要） */;
      thinkingMs?: number;
    }
  | {
      id: number;
      kind: 'summary';
      /** 思考总耗时（毫秒） */
      thoughtMs: number;
      edits: number;
      searches: number;
      reads: number;
      directories: number;
      tools: number;
      shellCommands: number;
      failed: number;
      /** 当前回合仍在运行（摘要不做弱化显示） */
      active?: boolean;
    }
  | {
      id: number;
      kind: 'tool';
      name: string;
      summary: string;
      /** Bash 等工具的简短描述：有值时标题直接显示描述（不再显示 name(summary)） */
      description?: string;
      /** Bash 命令原文（运行中显示 `$ command` 预览） */
      command?: string;
      status: 'done' | 'error' | 'denied';
      /** 工具返回的完整输出（折叠时只展示前 3 行，点击或 Ctrl+O 展开全文） */
      output: string;
      durationMs: number;
    }
  | {
      id: number;
      kind: 'background';
      description: string;
      status: 'completed' | 'failed';
      exitCode: number | null;
    }
  | {
      id: number;
      kind: 'completion';
      /** 回合完成动词（Baked/Brewed/Churned/Cogitated/Cooked/Crunched/Sautéed/Worked） */
      verb: string;
      /** 本回合耗时（毫秒） */
      durationMs: number;
      /** 完成时间戳（用于 `done H:MM`） */
      doneAt: number;
    }
  | { id: number; kind: 'todos'; todos: TodoItem[] }
  | { id: number; kind: 'system'; level: 'info' | 'warn' | 'error'; text: string }
  | {
      id: number;
      kind: 'banner';
      version: string;
      provider: string;
      model: string;
      cwd: string;
      billing: string;
    };

export type SummaryItem = Extract<TranscriptItem, { kind: 'summary' }>;

export interface LiveState {
  assistantText: string;
  thinking: string;
  tool: {
    name: string;
    summary: string;
    description?: string;
    command?: string;
    /** 工具开始时间（用于运行中标题上的已用时，如 `● desc · 4m 19s`） */
    startedAt?: number;
  } | null;
}

export const EMPTY_LIVE: LiveState = { assistantText: '', thinking: '', tool: null };

export interface ApprovalState {
  toolName: string;
  summary: string;
  reason?: string;
}

export interface ModelOption {
  provider: string;
  model: string;
  /** 展示用模型名（如 deepseek-flash[1m]），缺省用实际 model */
  displayModel?: string;
  current: boolean;
}

export interface ModelPickerState {
  options: ModelOption[];
  index: number;
}

export interface SlashCommandHint {
  name: string;
  description: string;
  usage?: string;
}
