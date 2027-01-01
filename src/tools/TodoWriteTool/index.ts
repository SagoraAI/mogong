import { z } from 'zod';
import { defineTool, okResult, type TodoStatus } from '../types.js';

const itemSchema = z.object({
  content: z.string().min(1).describe('待办内容'),
  status: z.enum(['pending', 'in_progress', 'completed']).describe('状态'),
  activeForm: z.string().optional().describe('进行中状态的描述（可选）'),
});

const schema = z.object({
  todos: z.array(itemSchema).describe('完整的待办列表（每次调用都传入全部清单，而不是增量）'),
});

function icon(status: TodoStatus): string {
  if (status === 'completed') return '☑';
  if (status === 'in_progress') return '◐';
  return '☐';
}

export const TodoWriteTool = defineTool({
  name: 'TodoWrite',
  description:
    '更新当前任务的待办列表（每次传入完整清单）。用于规划和跟踪多步骤任务，让用户看到当前进度。同一时间只应有一项处于 in_progress。',
  schema,
  readOnly: true,
  concurrencySafe: true,
  async execute({ todos }, ctx) {
    ctx.todos.replace(todos);
    const lines = ctx.todos
      .get()
      .map(
        (t) =>
          `${icon(t.status)} ${t.content}${t.status === 'in_progress' && t.activeForm ? `（${t.activeForm}）` : ''}`,
      );
    return okResult(`待办已更新（${todos.length} 项）：\n${lines.join('\n')}`);
  },
  formatSummary: ({ todos }) => {
    const done = todos.filter((t: { status: string }) => t.status === 'completed').length;
    return `${done}/${todos.length} 项完成`;
  },
});
