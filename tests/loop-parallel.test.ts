import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type AgentEvent, type LoopConfig, runAgentLoop } from '../src/agent/loop.js';
import type { MockTurnConfig } from '../src/config/settings.js';
import { userMessage } from '../src/core/messages.js';
import type { Message } from '../src/core/types.js';
import { HookRunner } from '../src/hooks/runner.js';
import { PermissionEngine } from '../src/permissions/engine.js';
import { MockProvider } from '../src/providers/mock.js';
import { FileStateTracker } from '../src/tools/file-state.js';
import { defineTool, TodoList, type Tool, ToolRegistry } from '../src/tools/types.js';

let cwd: string;

beforeEach(() => {
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mogong-par-'));
});

afterEach(() => {
  fs.rmSync(cwd, { recursive: true, force: true });
});

function sleepTool(name: string, ms: number, log: string[], readOnly: boolean): Tool {
  return defineTool({
    name,
    description: name,
    schema: z.object({}),
    readOnly,
    async execute() {
      log.push(`${name}:start`);
      await new Promise((r) => setTimeout(r, ms));
      log.push(`${name}:end`);
      return { content: `${name} done` };
    },
  });
}

function makeCfg(tools: Tool[], turns: MockTurnConfig[]): LoopConfig {
  return {
    provider: new MockProvider({ turns }),
    model: 'mock',
    system: 'sys',
    registry: new ToolRegistry(tools),
    permissions: new PermissionEngine({ cwd, mode: 'default' }),
    hooks: new HookRunner({}, cwd),
    approver: async () => ({ approved: true }),
    session: null,
    settings: {},
    cwd,
    sessionId: 'sess',
    fileState: new FileStateTracker(),
    todos: new TodoList(),
    spawnSubagent: null,
    contextWindow: 128000,
    maxTokens: 4096,
    maxTurns: 10,
    autoCompact: false,
  };
}

async function runLoop(history: Message[], cfg: LoopConfig): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const ev of runAgentLoop(history, cfg)) events.push(ev);
  return events;
}

describe('并行只读工具调度', () => {
  it('同一条消息里的多个只读安全工具并发执行，结果按原顺序回填', async () => {
    const log: string[] = [];
    const tools = [sleepTool('SlowA', 220, log, true), sleepTool('SlowB', 220, log, true)];
    const history: Message[] = [userMessage('go')];
    const cfg = makeCfg(tools, [
      {
        toolUse: [
          { name: 'SlowA', input: {} },
          { name: 'SlowB', input: {} },
        ],
      },
      { text: 'finished' },
    ]);
    const t0 = Date.now();
    const events = await runLoop(history, cfg);
    const elapsed = Date.now() - t0;

    // 并发：总耗时接近单个工具（~220ms）而不是两倍（串行需 ≥ 440ms）
    expect(elapsed).toBeLessThan(420);
    // 两个工具确实都在运行
    expect(log).toContain('SlowA:start');
    expect(log).toContain('SlowA:end');
    expect(log).toContain('SlowB:end');
    // 结果顺序与原 tool_use 顺序一致
    const toolResults = history[2]!.content;
    expect(toolResults).toHaveLength(2);
    expect(toolResults[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'call_mock_1_0', content: 'SlowA done' });
    expect(toolResults[1]).toMatchObject({ type: 'tool_result', tool_use_id: 'call_mock_1_1', content: 'SlowB done' });
    expect(events.filter((e) => e.type === 'tool_end')).toHaveLength(2);
    const done = events.find((e) => e.type === 'done');
    expect(done).toMatchObject({ reason: 'completed', turns: 2 });
  });

  it('写工具（非只读）保持串行执行', async () => {
    const log: string[] = [];
    const tools = [sleepTool('SlowWrite', 120, log, false)];
    const history: Message[] = [userMessage('go')];
    const cfg = makeCfg(tools, [
      {
        toolUse: [
          { name: 'SlowWrite', input: {} },
          { name: 'SlowWrite', input: {} },
        ],
      },
      { text: 'finished' },
    ]);
    const t0 = Date.now();
    await runLoop(history, cfg);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(230);
    expect(log).toEqual(['SlowWrite:start', 'SlowWrite:end', 'SlowWrite:start', 'SlowWrite:end']);
  });
});
