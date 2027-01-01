import { renderToString } from 'ink';
import React from 'react';
import stringWidth from 'string-width';
import { describe, expect, it } from 'vitest';
import { setLocale, t } from '../src/i18n.js';
import {
  backgroundText,
  buildDisplayItems,
  cleanToolOutput,
  clickTogglesExpansion,
  completionText,
  completionVerbFor,
  cutToWidth,
  formatDoneTime,
  ItemView,
  itemPlainLines,
  itemRows,
  summaryText,
  THINKING_TRUNCATE_CHARS,
  type TranscriptItem,
  TURN_COMPLETION_VERBS,
  thinkingExpandable,
  thinkingLine,
  toolDisplayLines,
  toolExpandable,
  toolOutputParts,
  truncateToWidth,
} from '../src/ui/components.js';
import { stripAnsi } from '../src/ui/selection.js';

const h = React.createElement;

const longThinking = `${'思'.repeat(100)} 中间 ${'考'.repeat(100)} 结尾`;

const items: TranscriptItem[] = [
  {
    id: 1,
    kind: 'banner',
    version: '0.1.0',
    provider: 'deepseek',
    model: 'deepseek-flash',
    cwd: '/tmp/mogong-测试/workspace',
    billing: 'API Usage Billing',
  },
  { id: 2, kind: 'system', level: 'info', text: '系统通知 system notice 混合文本，用来测试换行与宽度是否一致' },
  {
    id: 3,
    kind: 'user',
    text: '你好 hello 这是一段中文内容用来测试换行是否一致以及宽度问题，继续写点东西让它可能换行。',
  },
  {
    id: 4,
    kind: 'assistant',
    text: '这是助手的回复，包含中文和 English mixed content，再多写一点点让它换行展示。',
    thinking: '一些思考内容 thinking content 再一次拉长',
  },
  {
    id: 5,
    kind: 'tool',
    name: 'Bash',
    summary: 'echo hello && echo 一段比较长的中文命令描述用来换行',
    status: 'done',
    output: 'hello\nsecond line 中文预览内容第二行也长一点看看换行行为\n',
    durationMs: 12,
  },
  {
    id: 6,
    kind: 'todos',
    todos: [
      { id: '1', content: 'task one', status: 'completed' },
      { id: 2, content: 'task two 中文任务', status: 'in_progress', activeForm: 'doing task two' },
      { id: 3, content: 'task three', status: 'pending' },
    ],
  },
  {
    id: 7,
    kind: 'tool',
    name: 'Bash',
    summary: 'Listing x86 backend compiler functions — wc -l backend.rs',
    description: 'Listing x86 backend compiler functions',
    command: 'wc -l backend.rs encoder.rs',
    status: 'done',
    output: '42 backend.rs\n10 encoder.rs',
    durationMs: 34,
  },
  {
    id: 8,
    kind: 'tool',
    name: 'Bash',
    summary: 'Check status',
    description: 'Check status',
    command: 'git status',
    status: 'denied',
    output: '',
    durationMs: 0,
  },
  {
    id: 9,
    kind: 'tool',
    name: 'Read',
    summary: 'src/app.ts',
    status: 'done',
    output: ['line 1', 'line 2', 'line 3', 'line 4', `line 5 ${'很长的一行内容 '.repeat(20)}`, 'line 6'].join('\n'),
    durationMs: 8,
  },
  {
    id: 10,
    kind: 'assistant',
    text: '带长思考的回复',
    thinking: longThinking,
  },
];

describe('itemPlainLines 与 ItemView 渲染逐行一致', () => {
  for (const columns of [40, 60, 100]) {
    for (const expanded of [false, true]) {
      for (const item of items) {
        it(`${item.kind}#${item.id} @ ${columns} 列${expanded ? '（展开）' : ''}`, () => {
          const lines = itemPlainLines(item, columns, expanded);
          expect(itemRows(item, columns, expanded)).toBe(lines.length);
          const rendered = stripAnsi(renderToString(h(ItemView, { item, expanded, columns }), { columns }))
            .split('\n')
            .map((l) => l.trimEnd());
          // wrapAnsi(trim:false) 会在换行处保留行尾空格，Ink 输出时去掉行尾空白；比较时统一去掉
          expect(lines.map((l) => l.trimEnd())).toEqual(rendered);
        });
      }
    }
  }
});

describe('折叠的思考与工具输出可展开', () => {
  it('短思考不截断、不加展开提示', () => {
    const line = thinkingLine('短思考', false);
    expect(line).toBe(`✻ ${t('tui.thinking')}短思考`);
    expect(thinkingExpandable('短思考')).toBe(false);
  });

  it('超过 160 字符的思考折叠时截断并提示 ctrl+o 展开，展开后显示全文', () => {
    expect(thinkingExpandable(longThinking)).toBe(true);
    expect(Array.from(longThinking.replace(/\s+/g, ' ').trim()).length).toBeGreaterThan(THINKING_TRUNCATE_CHARS);
    const collapsed = thinkingLine(longThinking, false);
    expect(collapsed).toContain('…');
    expect(collapsed.endsWith(t('tui.expandHint'))).toBe(true);
    expect(thinkingLine(longThinking, true)).toBe(`✻ ${t('tui.thinking')}${longThinking}`);
  });

  it('按终端列宽折叠思考：始终单行，宽度不超过 columns，并带 ctrl+o 展开提示', () => {
    for (const columns of [40, 60, 100]) {
      const collapsed = thinkingLine(longThinking, false, columns);
      expect(collapsed).not.toContain('\n');
      expect(stringWidth(collapsed)).toBeLessThanOrEqual(columns);
      expect(collapsed.startsWith(`✻ ${t('tui.thinking')}`)).toBe(true);
      expect(collapsed.endsWith(t('tui.expandHint'))).toBe(true);
      expect(thinkingExpandable(longThinking, columns)).toBe(true);
    }
    // 能放下的短思考不截断、不加提示
    expect(thinkingLine('短思考', false, 80)).toBe(`✻ ${t('tui.thinking')}短思考`);
    expect(thinkingExpandable('短思考', 80)).toBe(false);
    // 展开态保留完整思考
    expect(thinkingLine(longThinking, true, 40)).toBe(`✻ ${t('tui.thinking')}${longThinking}`);
  });

  it('truncateToWidth / cutToWidth 按显示宽度（CJK 双宽）截断', () => {
    expect(truncateToWidth('abcdef', 10)).toBe('abcdef');
    expect(truncateToWidth('abcdef', 4)).toBe('abc…');
    expect(stringWidth(truncateToWidth('中文字符测试', 7))).toBeLessThanOrEqual(7);
    expect(cutToWidth('中文字符测试', 5)).toBe('中文');
    expect(truncateToWidth('中', 1)).toBe('…');
  });

  it('cleanToolOutput 隐藏 Bash 结果中的 Exit code: 0 / stdout: / stderr: 样板', () => {
    expect(cleanToolOutput('Bash', 'Exit code: 0\nstdout:\n---\nline 2\n')).toBe('---\nline 2');
    expect(cleanToolOutput('Bash', 'Exit code: 0\n(无输出)')).toBe(t('tui.noOutput'));
    expect(cleanToolOutput('Bash', 'Exit code: 0\nstdout:\n(无输出)')).toBe(t('tui.noOutput'));
    // 失败时保留 Exit code: N，stderr 直接接在输出后（不显示 stderr: 标签）
    expect(cleanToolOutput('Bash', 'Exit code: 2\nstderr:\nerr line\n')).toBe('Exit code: 2\nerr line');
    expect(cleanToolOutput('Bash', 'Exit code: 1\nstdout:\nout\nstderr:\nerr')).toBe('Exit code: 1\nout\nerr');
    // 超时/中断提示保留
    expect(cleanToolOutput('Bash', '命令超时（100 ms），已被终止。\nExit code: 0\nstdout:\nx')).toBe(
      '命令超时（100 ms），已被终止。\nx',
    );
    // 非 Bash 工具与不符合该格式的内容原样返回
    expect(cleanToolOutput('Read', 'Exit code: 0\nstdout:\nx')).toBe('Exit code: 0\nstdout:\nx');
    expect(cleanToolOutput('Bash', 'plain output')).toBe('plain output');
  });

  it('toolOutputParts 忽略末尾空行并判断是否截断', () => {
    expect(toolOutputParts('a\nb\n')).toEqual({ preview: ['a', 'b'], full: ['a', 'b'], truncated: false });
    expect(toolOutputParts('')).toEqual({
      preview: [t('tui.noOutput')],
      full: [t('tui.noOutput')],
      truncated: false,
    });
    const four = toolOutputParts('1\n2\n3\n4');
    expect(four.truncated).toBe(true);
    expect(four.preview).toEqual(['1', '2', '3', t('tui.moreLines', { n: 4 })]);
    expect(four.full).toEqual(['1', '2', '3', '4']);
    expect(toolExpandable('1\n2\n3\n4')).toBe(true);
    expect(toolExpandable('1\n2')).toBe(false);
    expect(toolExpandable(`${'x'.repeat(121)}`)).toBe(true);
  });

  it('工具输出折叠时在末行追加展开提示，展开时显示完整内容', () => {
    const output = '1\n2\n3\n4\n5';
    const collapsed = toolDisplayLines(output, false);
    expect(collapsed[collapsed.length - 1]).toBe(`${t('tui.moreLines', { n: 5 })} ${t('tui.expandHint')}`);
    expect(toolDisplayLines(output, true)).toEqual(['1', '2', '3', '4', '5']);
    // 未截断的输出不追加提示
    expect(toolDisplayLines('ok', false)).toEqual(['ok']);
  });

  it('clickTogglesExpansion：工具项内容行可点击，思考行仅在截断时可点击', () => {
    const toolItem: TranscriptItem = {
      id: 20,
      kind: 'tool',
      name: 'Read',
      summary: 'src/app.ts',
      status: 'done',
      output: '1\n2\n3\n4',
      durationMs: 1,
    };
    expect(clickTogglesExpansion(toolItem, 0, 80, false)).toBe(false);
    expect(clickTogglesExpansion(toolItem, 1, 80, false)).toBe(true);

    const shortTool: TranscriptItem = { ...toolItem, id: 21, output: 'only one line' };
    expect(clickTogglesExpansion(shortTool, 1, 80, false)).toBe(false);

    const thinkingItem: TranscriptItem = { id: 22, kind: 'assistant', text: '回复', thinking: longThinking };
    expect(clickTogglesExpansion(thinkingItem, 0, 80, false)).toBe(false);
    expect(clickTogglesExpansion(thinkingItem, 1, 80, false)).toBe(true);
    // 折叠时思考只占一行：第 2 行（若有）不可点击
    expect(clickTogglesExpansion(thinkingItem, 2, 80, false)).toBe(false);
    expect(clickTogglesExpansion(thinkingItem, 999, 80, false)).toBe(false);
    // 展开后换行的思考区域仍可点击
    expect(clickTogglesExpansion(thinkingItem, 2, 80, true)).toBe(true);

    const plainAssistant: TranscriptItem = { id: 23, kind: 'assistant', text: '普通回复' };
    expect(clickTogglesExpansion(plainAssistant, 1, 80, false)).toBe(false);
  });
});

describe('折叠式会话显示：回合摘要', () => {
  const tool = (id: number, name: string, status: 'done' | 'error' = 'done'): TranscriptItem => ({
    id,
    kind: 'tool',
    name,
    summary: name,
    status,
    output: 'ok',
    durationMs: 1,
  });
  const items: TranscriptItem[] = [
    { id: 1, kind: 'user', text: '继续' },
    { id: 2, kind: 'assistant', text: '', thinking: '先搜一下', thinkingMs: 418_000 },
    tool(3, 'Grep'),
    tool(4, 'Read'),
    tool(5, 'Grep'),
    tool(6, 'Glob'),
    tool(7, 'Edit'),
    tool(8, 'Bash', 'error'),
    tool(9, 'TodoWrite'),
    { id: 10, kind: 'assistant', text: '最终回复', thinking: '再想想', thinkingMs: 2_000 },
  ];

  it('默认把连续工具/思考折叠成摘要行，正文消息保留且隐藏思考', () => {
    const display = buildDisplayItems(items, false, true);
    expect(display.map((i) => i.kind)).toEqual(['user', 'summary', 'assistant']);
    const summary = display[1]!;
    expect(summary.kind).toBe('summary');
    if (summary.kind !== 'summary') throw new Error('expected summary');
    expect(summary.thoughtMs).toBe(420_000);
    expect(summary.edits).toBe(1);
    expect(summary.searches).toBe(2);
    expect(summary.reads).toBe(1);
    expect(summary.directories).toBe(1);
    expect(summary.tools).toBe(1);
    expect(summary.shellCommands).toBe(1);
    expect(summary.failed).toBe(1);
    expect(summary.active).toBe(true);
    expect(summary.id).toBe(-10);
    // 正文条目在折叠模式下去掉思考部分
    expect(display[2]).toEqual({ id: 10, kind: 'assistant', text: '最终回复' });
    // 回合结束后摘要弱化显示
    const done = buildDisplayItems(items, false, false);
    expect(done[1]!.kind === 'summary' && done[1]!.active).toBe(false);
  });

  it('summaryText 使用固定英文文案与计数（单复数、失败后缀，不随语言变化）', () => {
    const summary = buildDisplayItems(items, false, false)[1]!;
    if (summary.kind !== 'summary') throw new Error('expected summary');
    const expected =
      '  Thought for 7m 0s, edited 1 file, searched for 2 patterns, read 1 file, listed 1 directory, called 1 tool, ran 1 shell command · 1 failed';
    setLocale('en');
    expect(summaryText(summary)).toBe(expected);
    setLocale('zh');
    expect(summaryText(summary)).toBe(expected);
    const oneOnly: TranscriptItem = {
      id: -99,
      kind: 'summary',
      thoughtMs: 500,
      edits: 0,
      searches: 1,
      reads: 0,
      directories: 0,
      tools: 0,
      shellCommands: 0,
      failed: 0,
    };
    expect(summaryText(oneOnly)).toBe('  Thought for 1s, searched for 1 pattern');
    // 只有命令时：只含 1 个 shell 命令子句
    const bashOnly: TranscriptItem = {
      id: -98,
      kind: 'summary',
      thoughtMs: 175_000,
      edits: 0,
      searches: 0,
      reads: 0,
      directories: 0,
      tools: 0,
      shellCommands: 1,
      failed: 0,
    };
    expect(summaryText(bashOnly)).toBe('  Thought for 2m 55s, ran 1 shell command');
  });

  it('backgroundText 与后台通知条目：渲染一致，并打断摘要分组', () => {
    const completed: TranscriptItem = {
      id: -50,
      kind: 'background',
      description: 'Run steady baseline and timers A/B',
      status: 'completed',
      exitCode: 0,
    };
    const failed: TranscriptItem = {
      id: -51,
      kind: 'background',
      description: 'Wait for steady A/B completion',
      status: 'failed',
      exitCode: 1,
    };
    if (completed.kind !== 'background' || failed.kind !== 'background') throw new Error('kind');
    expect(backgroundText(completed)).toBe(
      'Background command "Run steady baseline and timers A/B" completed (exit code 0)',
    );
    expect(backgroundText(failed)).toBe('Background command "Wait for steady A/B completion" failed with exit code 1');
    for (const columns of [40, 100]) {
      for (const item of [completed, failed]) {
        const lines = itemPlainLines(item, columns, false);
        expect(itemRows(item, columns, false)).toBe(lines.length);
        const rendered = stripAnsi(renderToString(h(ItemView, { item, expanded: false, columns }), { columns }))
          .split('\n')
          .map((l) => l.trimEnd());
        expect(lines.map((l) => l.trimEnd())).toEqual(rendered);
      }
    }
    // 后台通知属于非工作条目：前后的工具/思考分成两段摘要
    const stream: TranscriptItem[] = [
      { id: 1, kind: 'user', text: 'go' },
      tool(2, 'Bash'),
      { id: 3, kind: 'background', description: '任务 A', status: 'completed', exitCode: 0 },
      tool(4, 'Read'),
      { id: 5, kind: 'assistant', text: '结束' },
    ];
    const display = buildDisplayItems(stream, false, false);
    expect(display.map((i) => i.kind)).toEqual(['user', 'summary', 'background', 'summary', 'assistant']);
    expect(display[1]!.kind === 'summary' && display[1]!.shellCommands).toBe(1);
    expect(display[3]!.kind === 'summary' && display[3]!.reads).toBe(1);
  });

  it('展开模式返回全部明细条目', () => {
    expect(buildDisplayItems(items, true, true)).toEqual(items);
    expect(buildDisplayItems(items, true, false)).toEqual(items);
  });

  it('折叠模式隐藏回合中间过程的助手正文（不打断摘要），仅保留最终正文', () => {
    const stream: TranscriptItem[] = [
      { id: 1, kind: 'user', text: 'go' },
      { id: 2, kind: 'assistant', text: '先说一句再跑命令', thinking: '先想', thinkingMs: 1_000 },
      tool(3, 'Bash'),
      { id: 4, kind: 'assistant', text: '等待中，继续说明' },
      tool(5, 'Read'),
      { id: 6, kind: 'assistant', text: '最终答案', thinking: '收尾', thinkingMs: 2_000 },
    ];
    const display = buildDisplayItems(stream, false, false);
    expect(display.map((i) => i.kind)).toEqual(['user', 'summary', 'assistant']);
    const summary = display[1]!;
    if (summary.kind !== 'summary') throw new Error('expected summary');
    expect(summary.thoughtMs).toBe(3_000);
    expect(summary.shellCommands).toBe(1);
    expect(summary.reads).toBe(1);
    expect(display[2]).toEqual({ id: 6, kind: 'assistant', text: '最终答案' });
    // 展开明细时中间正文与工具调用全部保留
    expect(buildDisplayItems(stream, true, false)).toEqual(stream);
  });

  it('摘要行 ItemView 与 itemPlainLines 逐行一致（含换行）', () => {
    setLocale('en');
    const summary = buildDisplayItems(items, false, false)[1]!;
    for (const columns of [40, 80, 140]) {
      const lines = itemPlainLines(summary, columns, false);
      expect(itemRows(summary, columns, false)).toBe(lines.length);
      const rendered = stripAnsi(renderToString(h(ItemView, { item: summary, expanded: false, columns }), { columns }))
        .split('\n')
        .map((l) => l.trimEnd());
      expect(lines.map((l) => l.trimEnd())).toEqual(rendered);
    }
    setLocale('zh');
    // 固定英文文案，子句之间使用英文逗号 + 空格连接
    expect(summaryText(summary).startsWith('  Thought for 7m 0s, ')).toBe(true);
  });
});

describe('回合完成行（TurnDuration）', () => {
  it('完成动词表与确定性选择', () => {
    expect([...TURN_COMPLETION_VERBS]).toEqual([
      'Baked',
      'Brewed',
      'Churned',
      'Cogitated',
      'Cooked',
      'Crunched',
      'Sautéed',
      'Worked',
    ]);
    const a = completionVerbFor('session:1');
    expect(a).toBe(completionVerbFor('session:1'));
    expect(TURN_COMPLETION_VERBS).toContain(a as (typeof TURN_COMPLETION_VERBS)[number]);
    // 不同种子能落到不同动词（至少存在变化，不是常量）
    const verbs = new Set(Array.from({ length: 40 }, (_, i) => completionVerbFor(`seed-${i}`)));
    expect(verbs.size).toBeGreaterThan(1);
  });

  it('完成时间按 24 小时制 H:MM 格式化', () => {
    expect(formatDoneTime(new Date(2026, 0, 1, 7, 41).getTime())).toBe('7:41');
    expect(formatDoneTime(new Date(2026, 0, 1, 7, 5).getTime())).toBe('7:05');
    expect(formatDoneTime(new Date(2026, 0, 1, 19, 41).getTime())).toBe('19:41');
  });

  it('completionText 与 ItemView/itemPlainLines 渲染一致，并跟在最终回复之后', () => {
    const item: TranscriptItem = {
      id: 200,
      kind: 'completion',
      verb: 'Cogitated',
      durationMs: 350_000,
      doneAt: new Date(2026, 0, 1, 7, 41).getTime(),
    };
    if (item.kind !== 'completion') throw new Error('kind');
    expect(completionText(item)).toBe('✻ Cogitated for 5m 50s · done 7:41');
    for (const columns of [40, 80, 120]) {
      const lines = itemPlainLines(item, columns, false);
      expect(itemRows(item, columns, false)).toBe(lines.length);
      const rendered = stripAnsi(renderToString(h(ItemView, { item, expanded: false, columns }), { columns }))
        .split('\n')
        .map((l) => l.trimEnd());
      expect(lines.map((l) => l.trimEnd())).toEqual(rendered);
    }
    const bashItem: TranscriptItem = {
      id: 2,
      kind: 'tool',
      name: 'Bash',
      summary: 'Bash',
      status: 'done',
      output: 'ok',
      durationMs: 1,
    };
    const stream: TranscriptItem[] = [
      { id: 1, kind: 'user', text: 'go' },
      bashItem,
      { id: 3, kind: 'assistant', text: '最终回复' },
      item,
    ];
    const condensed = buildDisplayItems(stream, false, false);
    expect(condensed.map((i) => i.kind)).toEqual(['user', 'summary', 'assistant', 'completion']);
    const detailed = buildDisplayItems(stream, true, false);
    expect(detailed.map((i) => i.kind)).toEqual(['user', 'tool', 'assistant', 'completion']);
  });
});
