import { z } from 'zod';
import type { Settings } from '../config/settings.js';
import type { ToolSpec } from '../core/types.js';
import type { BackgroundTaskManager } from '../tasks/background.js';
import type { FileStateTracker } from './file-state.js';

export interface ToolResult {
  content: string;
  isError?: boolean;
  /** 仅用于 TUI 展示的文本（缺省时显示 content）；模型仍看到 content */
  display?: string;
}

export function okResult(content: string): ToolResult {
  return { content };
}

export function errResult(content: string): ToolResult {
  return { content, isError: true };
}

export type TodoStatus = 'pending' | 'in_progress' | 'completed';

export interface TodoItem {
  content: string;
  status: TodoStatus;
  activeForm?: string;
}

export class TodoList {
  private items: TodoItem[] = [];

  get(): TodoItem[] {
    return this.items.map((i) => ({ ...i }));
  }

  replace(items: TodoItem[]): void {
    this.items = items.map((i) => ({ ...i }));
  }

  clear(): void {
    this.items = [];
  }
}

export interface SubagentRequest {
  description: string;
  prompt: string;
  subagentType: 'general-purpose' | 'explore';
}

export interface ToolContext {
  cwd: string;
  sessionId: string;
  signal?: AbortSignal;
  settings: Settings;
  fileState: FileStateTracker;
  todos: TodoList;
  spawnSubagent?: (req: SubagentRequest) => Promise<ToolResult>;
  fetchFn?: typeof fetch;
  /** 后台任务管理器（Bash 的 run_in_background 与 Ctrl+B 转后台） */
  background?: BackgroundTaskManager;
}

export type ValidationResult = { ok: true; value: any } | { ok: false; error: string };

export interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
  concurrencySafe: boolean;
  validate(input: unknown): ValidationResult;
  execute(input: any, ctx: ToolContext): Promise<ToolResult>;
  formatSummary?(input: any): string;
  getResource?(input: any): string | undefined;
  getPaths?(input: any): string[];
}

export interface DefineToolConfig<I> {
  name: string;
  description: string;
  schema: z.ZodType<I>;
  readOnly?: boolean;
  concurrencySafe?: boolean;
  execute(input: I, ctx: ToolContext): Promise<ToolResult>;
  formatSummary?(input: I): string;
  getResource?(input: I): string | undefined;
  getPaths?(input: I): string[];
}

export function zodToJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema) as unknown as Record<string, unknown>;
  delete json.$schema;
  return json;
}

/** 用 zod schema 定义一个工具：一份 schema 同时用于模型定义、运行时校验与 JSON Schema 输出 */
export function defineTool<I>(cfg: DefineToolConfig<I>): Tool {
  const inputSchema = zodToJsonSchema(cfg.schema);
  const tool: Tool = {
    name: cfg.name,
    description: cfg.description,
    inputSchema,
    readOnly: cfg.readOnly ?? false,
    concurrencySafe: cfg.concurrencySafe ?? cfg.readOnly ?? false,
    validate(input: unknown): ValidationResult {
      const parsed = cfg.schema.safeParse(input);
      if (parsed.success) return { ok: true, value: parsed.data };
      const issues = parsed.error.issues
        .map((i) => `${i.path.length > 0 ? i.path.join('.') : '(root)'}: ${i.message}`)
        .join('; ');
      return { ok: false, error: `InputValidationError: ${issues}` };
    },
    execute: (input, ctx) => cfg.execute(input as I, ctx),
  };
  if (cfg.formatSummary) {
    const fmt = cfg.formatSummary;
    tool.formatSummary = (input) => {
      try {
        return fmt(input as I);
      } catch {
        return '';
      }
    };
  }
  if (cfg.getResource) {
    const get = cfg.getResource;
    tool.getResource = (input) => {
      try {
        return get(input as I);
      } catch {
        return undefined;
      }
    };
  }
  if (cfg.getPaths) {
    const get = cfg.getPaths;
    tool.getPaths = (input) => {
      try {
        return get(input as I) ?? [];
      } catch {
        return [];
      }
    };
  }
  return tool;
}

export class ToolRegistry {
  private readonly map = new Map<string, Tool>();

  constructor(tools: Tool[]) {
    for (const t of tools) this.map.set(t.name, t);
  }

  get(name: string): Tool | undefined {
    return this.map.get(name);
  }

  list(): Tool[] {
    return [...this.map.values()];
  }

  names(): string[] {
    return [...this.map.keys()];
  }

  specs(): ToolSpec[] {
    return this.list().map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
  }

  without(names: string[]): ToolRegistry {
    return new ToolRegistry(this.list().filter((t) => !names.includes(t.name)));
  }

  only(names: string[]): ToolRegistry {
    return new ToolRegistry(this.list().filter((t) => names.includes(t.name)));
  }
}
