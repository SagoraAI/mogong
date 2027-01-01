import { z } from 'zod';
import { defineTool, errResult } from '../types.js';

const schema = z.object({
  description: z.string().min(1).describe('3-6 个词的简短任务描述（用于界面展示）'),
  prompt: z
    .string()
    .min(1)
    .describe('派发给子代理的完整任务说明。子代理看不到当前对话，必须给出完成任务所需的全部上下文、目标与期望输出'),
  subagent_type: z
    .enum(['general-purpose', 'explore'])
    .optional()
    .describe(
      'explore：只读探索（Read/Glob/Grep/WebFetch），适合在代码库中定位信息；general-purpose：完整工具能力（默认）',
    ),
});

export const TaskTool = defineTool({
  name: 'Task',
  description:
    '派发一个拥有独立上下文的子代理去完成子任务，并返回它的最终报告。适合开放式的代码库搜索、调研或多步骤子任务。子代理看不到当前对话，prompt 必须自包含；子代理不能向用户提问，必须自行完成并简报结果。',
  schema,
  readOnly: false,
  async execute({ description, prompt, subagent_type }, ctx) {
    if (!ctx.spawnSubagent) {
      return errResult('当前上下文无法派生子代理（嵌套过深或未启用子代理功能）。请直接使用其他工具完成任务。');
    }
    return ctx.spawnSubagent({
      description,
      prompt,
      subagentType: subagent_type ?? 'general-purpose',
    });
  },
  formatSummary: ({ description, subagent_type }) => `${subagent_type ?? 'general-purpose'}: ${description}`,
});
