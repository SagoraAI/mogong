import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { compactConversation } from '../src/agent/compaction.js';
import {
  buildSubagentSystemPrompt,
  buildSystemPrompt,
  estimateConversationTokens,
  estimateMessageTokens,
  estimateTextTokens,
  expandImports,
  loadMemoryFiles,
  microcompact,
} from '../src/agent/context.js';
import { estimateCost, lookupPricing } from '../src/agent/cost.js';
import { compactedSummaryMessage, textOf, userMessage } from '../src/core/messages.js';
import type { Message } from '../src/core/types.js';
import { MockProvider } from '../src/providers/mock.js';
import { findSessionFile, listSessionFiles, projectKey, readSessionFile, SessionStore } from '../src/session/store.js';

let tmp: string;
let savedHome: string | undefined;
let home: string;

beforeEach(() => {
  savedHome = process.env.MOGONG_HOME;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mogong-sess-'));
  home = path.join(tmp, 'home');
  fs.mkdirSync(home, { recursive: true });
  process.env.MOGONG_HOME = home;
});

afterEach(() => {
  if (savedHome === undefined) delete process.env.MOGONG_HOME;
  else process.env.MOGONG_HOME = savedHome;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('SessionStore', () => {
  it('追加、重放与按目录隔离', () => {
    const cwdA = path.join(tmp, 'projA');
    const cwdB = path.join(tmp, 'projB');
    fs.mkdirSync(cwdA);
    fs.mkdirSync(cwdB);

    const store = SessionStore.create(cwdA, 'mock', 'mock-model');
    expect(fs.existsSync(store.filePath)).toBe(true);
    store.appendMessage(userMessage('你好'), undefined);
    store.appendMessage(
      { role: 'assistant', content: [{ type: 'text', text: '回答' }] },
      { inputTokens: 10, outputTokens: 5 },
    );
    store.appendUsage({ inputTokens: 3, outputTokens: 2 });

    const state = readSessionFile(store.filePath);
    expect(state.meta?.sessionId).toBe(store.sessionId);
    expect(state.messages).toHaveLength(2);
    expect(state.usage).toEqual({ inputTokens: 13, outputTokens: 7 });

    const listA = listSessionFiles(cwdA);
    expect(listA).toHaveLength(1);
    expect(listA[0]!.preview).toBe('你好');
    expect(listA[0]!.model).toBe('mock-model');
    expect(listSessionFiles(cwdB)).toHaveLength(0);
    expect(projectKey(cwdA)).not.toBe(projectKey(cwdB));
  });

  it('compact 条目重放为 [摘要消息, ...kept]；损坏行被跳过', () => {
    const cwd = path.join(tmp, 'proj');
    fs.mkdirSync(cwd);
    const store = SessionStore.create(cwd, 'mock', 'm');
    store.appendMessage(userMessage('旧问题'));
    store.appendMessage(userMessage('旧回答'), { inputTokens: 5, outputTokens: 1 });
    const kept: Message[] = [{ role: 'assistant', content: [{ type: 'text', text: '保留的回答' }] }];
    store.appendCompact('这里是很早之前的摘要', kept, 1);
    // 追加损坏行与一条新消息
    fs.appendFileSync(store.filePath, '{broken json line\n');
    store.appendMessage(userMessage('新问题'));

    const state = readSessionFile(store.filePath);
    expect(state.messages).toHaveLength(3);
    expect(textOf(state.messages[0]!)).toContain('这里是很早之前的摘要');
    expect(textOf(state.messages[1]!)).toBe('保留的回答');
    expect(textOf(state.messages[2]!)).toBe('新问题');
    // usage 仍累计 compact 之前的消息用量
    expect(state.usage.inputTokens).toBe(5);
  });

  it('findSessionFile 支持 latest、id 前缀与直接路径', () => {
    const cwd = path.join(tmp, 'proj2');
    fs.mkdirSync(cwd);
    const s1 = SessionStore.create(cwd, 'mock', 'm');
    s1.appendMessage(userMessage('first'));
    const s2 = SessionStore.create(cwd, 'mock', 'm');
    s2.appendMessage(userMessage('second'));

    expect(findSessionFile(cwd, 'latest')).toBeTruthy();
    expect(findSessionFile(cwd, s1.sessionId.slice(0, s1.sessionId.length - 1))).toBe(s1.filePath);
    expect(findSessionFile(cwd, s1.filePath)).toBe(s1.filePath);
    expect(findSessionFile(cwd, 'zzzzzz')).toBeUndefined();
  });
});

describe('记忆文件与系统提示', () => {
  it('加载全局 + 祖先目录 + cwd 的记忆文件，按 MOGONG.md > AGENTS.md > CLAUDE.md 取第一个', () => {
    const repo = path.join(tmp, 'repo');
    const sub = path.join(repo, 'packages/app');
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(home, 'MOGONG.md'), '全局约定');
    fs.writeFileSync(path.join(repo, 'AGENTS.md'), '仓库约定');
    fs.writeFileSync(path.join(repo, 'MOGONG.md'), '仓库 MOGONG 优先');
    fs.writeFileSync(path.join(sub, 'CLAUDE.md'), '子目录约定');

    const files = loadMemoryFiles(sub, home);
    const contents = files.map((f) => f.content);
    expect(contents).toContain('全局约定');
    expect(contents).toContain('仓库 MOGONG 优先');
    expect(contents).not.toContain('仓库约定'); // 同级已有 MOGONG.md
    expect(contents).toContain('子目录约定');
  });

  it('@import 展开嵌套引用、防环、忽略代码围栏', () => {
    const dir = path.join(tmp, 'mem');
    fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'docs/guide.md'), '指南正文');
    fs.writeFileSync(path.join(dir, 'b.md'), 'B 内容\n@docs/guide.md');
    fs.writeFileSync(path.join(dir, 'loop-a.md'), 'A\n@loop-b.md');
    fs.writeFileSync(path.join(dir, 'loop-b.md'), 'B\n@loop-a.md');
    const main = ['主文档', '@b.md', '```', '@docs/guide.md', '```', '@missing.md'].join('\n');

    const out = expandImports(path.join(dir, 'main.md'), main);
    expect(out).toContain('指南正文');
    expect(out.match(/指南正文/g)!.length).toBe(1); // 围栏内那一行不展开
    expect(out).toContain('B 内容');

    const loop = expandImports(path.join(dir, 'loop-a.md'), fs.readFileSync(path.join(dir, 'loop-a.md'), 'utf8'));
    expect(loop).toContain('A');
    expect(loop).toContain('B');
  });

  it('系统提示包含环境信息、行为准则与记忆', () => {
    const prompt = buildSystemPrompt({
      cwd: '/tmp/project',
      model: 'deepseek-chat',
      provider: 'deepseek',
      memory: [{ path: '/tmp/project/MOGONG.md', content: '使用 pnpm' }],
    });
    expect(prompt).toContain('墨工（Mogong）');
    expect(prompt).toContain('/tmp/project');
    expect(prompt).toContain('deepseek-chat');
    expect(prompt).toContain('使用 pnpm');
    expect(prompt).toContain('行为准则');

    const sub = buildSubagentSystemPrompt({ cwd: '/tmp/p', type: 'explore', model: 'm', provider: 'x' });
    expect(sub).toContain('只读探索代理');
  });
});

describe('Token 估算与 microcompact', () => {
  it('CJK 感知估算', () => {
    expect(estimateTextTokens('')).toBe(0);
    expect(estimateTextTokens('你好')).toBe(2);
    expect(estimateTextTokens('hello world')).toBe(Math.ceil(11 * 0.27));
    expect(estimateTextTokens('你好world')).toBe(2 + Math.ceil(5 * 0.27));
  });

  it('消息与会话估算随内容增长', () => {
    const m1 = userMessage('hi');
    const m2 = userMessage('hi'.repeat(200));
    expect(estimateMessageTokens(m2)).toBeGreaterThan(estimateMessageTokens(m1));
    const conv = estimateConversationTokens(
      'sys',
      [m1, m2],
      [{ name: 'Read', description: 'd', inputSchema: { type: 'object' } }],
    );
    expect(conv).toBeGreaterThan(estimateConversationTokens('sys', [m1, m2], []));
  });

  it('microcompact 清理较早的大块 tool_result，保留最近消息', () => {
    const big = { type: 'tool_result' as const, tool_use_id: 't1', content: 'x'.repeat(3000) };
    const messages: Message[] = [
      { role: 'user', content: [big] },
      { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', content: 'y'.repeat(3000) }] },
      { role: 'assistant', content: [{ type: 'text', text: 'ok2' }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't3', content: 'z'.repeat(3000) }] },
    ];
    const res = microcompact(messages, { keepRecent: 2, thresholdChars: 1000 });
    expect(res.cleared).toBe(2);
    expect(res.messages[0]!.content[0]).toMatchObject({ type: 'tool_result' });
    expect((res.messages[0]!.content[0] as { content: string }).content).toContain('已清理');
    // 最近 2 条不动
    expect((res.messages[4]!.content[0] as { content: string }).content).toHaveLength(3000);
    // 原始数组未被修改
    expect((messages[0]!.content[0] as { content: string }).content).toHaveLength(3000);
  });
});

describe('compaction 与 cost', () => {
  it('compactConversation 调用 provider 生成摘要并保留尾巴', async () => {
    const messages: Message[] = [];
    for (let i = 0; i < 6; i++) messages.push(userMessage(`第 ${i} 条消息 ${'内容'.repeat(20)}`));
    const provider = new MockProvider({ turns: [{ text: '摘要：完成了六条消息的处理。' }] });
    const res = await compactConversation({
      messages,
      provider,
      model: 'mock',
      contextWindow: 1000,
      instructions: '重点保留文件名',
    });
    expect(res.summary).toContain('摘要');
    expect(res.dropped).toBeGreaterThan(0);
    expect(res.kept.length + res.dropped).toBe(messages.length);
    expect(res.kept.length).toBeGreaterThan(0);
    // 摘要请求不含工具
    expect(provider.defaultModel).toBe('mock');
    // compactedSummaryMessage 格式
    const summaryMsg = compactedSummaryMessage(res.summary);
    expect(textOf(summaryMsg)).toContain('<summary>');
  });

  it('对话太短时拒绝压缩', async () => {
    const provider = new MockProvider({ turns: [{ text: 'x' }] });
    await expect(
      compactConversation({
        messages: [userMessage('a'), userMessage('b')],
        provider,
        model: 'm',
        contextWindow: 1000,
      }),
    ).rejects.toThrow(/太短/);
  });

  it('cost 估算', () => {
    expect(lookupPricing('deepseek-chat')).toBeTruthy();
    expect(lookupPricing('unknown-model-xyz')).toBeUndefined();
    const cost = estimateCost('deepseek-chat', { inputTokens: 1_000_000, outputTokens: 0 });
    expect(cost).toBeCloseTo(0.27, 5);
    expect(estimateCost('unknown-model-xyz', { inputTokens: 1, outputTokens: 1 })).toBeUndefined();
  });
});
