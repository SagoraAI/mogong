import { renderToString } from 'ink';
import React from 'react';
import stringWidth from 'string-width';
import { describe, expect, it } from 'vitest';
import { ItemView, itemPlainLines, itemRows, MarkdownView, type TranscriptItem } from '../src/ui/components.js';
import { stripAnsi } from '../src/ui/selection.js';
import {
  hasMarkdownSyntax,
  layoutMarkdown,
  markdownPlainLines,
  parseInline,
  wrapMdSpans,
} from '../src/utils/markdown.js';

const h = React.createElement;

const SAMPLE = [
  '## 1. PLAN-VCPU（`docs/plans/vcpu.md`）—— 主要活跃方向',
  '',
  '- **已完成**：S0–S4、partial-tail T1',
  '- 下一步候选：',
  '  - word div helper 内联',
  '  - memory fast-path 特化',
  '- [x] 已完成任务',
  '- [ ] 未完成任务',
  '',
  '1. 第一步',
  '2. 第二步',
  '',
  '> 引用里的 *斜体* 与 `代码`',
  '',
  '```ts',
  'const answer = 42;',
  'console.log(answer);',
  '```',
  '',
  '链接：[Anthropic](https://example.com) 与 `inline`',
  '',
  '| 列 A | 列 B |',
  '| --- | --- |',
  '| 1 | 二 |',
].join('\n');

describe('Markdown 解析与渲染布局', () => {
  it('hasMarkdownSyntax 识别常见语法并放行纯文本', () => {
    expect(hasMarkdownSyntax('# 标题')).toBe(true);
    expect(hasMarkdownSyntax('**粗体**')).toBe(true);
    expect(hasMarkdownSyntax('- 列表')).toBe(true);
    expect(hasMarkdownSyntax('> 引用')).toBe(true);
    expect(hasMarkdownSyntax('```\ncode\n```')).toBe(true);
    expect(hasMarkdownSyntax('这是普通的中文和 English mixed content，没有语法。')).toBe(false);
    expect(hasMarkdownSyntax('some plain line\nsecond plain line')).toBe(false);
  });

  it('layoutMarkdown 渲染标题、粗体、行内代码、列表、引用、代码块与表格（去掉标记符号）', () => {
    const plain = markdownPlainLines(SAMPLE, 100).join('\n');
    expect(plain).toContain('1. PLAN-VCPU（docs/plans/vcpu.md）—— 主要活跃方向');
    expect(plain).not.toContain('## 1.');
    expect(plain).toContain('- 已完成：S0–S4、partial-tail T1');
    expect(plain).not.toContain('**');
    expect(plain).toContain('  - word div helper 内联');
    expect(plain).toContain('☑ 已完成任务');
    expect(plain).toContain('☐ 未完成任务');
    expect(plain).toContain('1. 第一步');
    expect(plain).toContain('2. 第二步');
    expect(plain).toContain('│ 引用里的 斜体 与 代码');
    expect(plain).toContain('const answer = 42;');
    expect(plain).toContain('链接：Anthropic 与 inline');
    expect(plain).not.toContain('](https://');
    expect(plain).toContain('| 列 A | 列 B |');
    expect(plain).toContain('|------|------|');
    expect(plain).toContain('| 1    | 二   |');
    // 代码块中的行不会被解析为 markdown 或加粗
    expect(plain).not.toContain('```');
  });

  it('所有渲染行宽度不超过终端列数（CJK 宽字符感知）', () => {
    for (const columns of [30, 50, 80]) {
      for (const line of markdownPlainLines(SAMPLE, columns)) {
        expect(stringWidth(line)).toBeLessThanOrEqual(columns);
      }
    }
  });

  it('行内样式：粗体/斜体/下划线/代码/链接颜色', () => {
    const spans = parseInline('**粗体** *斜体* `code` [链接](https://x.y) plain');
    const find = (text: string) => spans.find((s) => s.text === text);
    expect(find('粗体')?.style.bold).toBe(true);
    expect(find('斜体')?.style.italic).toBe(true);
    expect(find('code')?.style.color).toBe('yellow');
    expect(find('链接')?.style.underline).toBe(true);
    expect(find('链接')?.style.color).toBe('cyan');
    expect(find(' plain')?.style).toEqual({});
    // 下划线标识符（snake_case）不被误判为斜体
    const snake = parseInline('use_file_state and foo_bar_baz');
    expect(snake.map((s) => s.text).join('')).toBe('use_file_state and foo_bar_baz');
    expect(snake.every((s) => !s.style.italic)).toBe(true);
  });

  it('标题/代码块/列表/引用与相邻块之间插入空行', () => {
    const lines = markdownPlainLines('# 标题\n段落一\n段落二\n- 项一\n- 项二\n```\ncode\n```\n结尾', 80);
    expect(lines).toEqual(['标题', '', '段落一', '段落二', '', '- 项一', '- 项二', '', 'code', '', '结尾']);
  });

  it('长列表项换行后使用悬挂缩进', () => {
    const long =
      '- 这是一个非常非常长的列表项，用来验证换行之后的悬挂缩进是否与前面的标记宽度对齐，再多写一些中文内容。';
    const lines = markdownPlainLines(long, 30);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines[0]!.startsWith('- ')).toBe(true);
    for (const l of lines.slice(1)) {
      expect(l.startsWith('  ')).toBe(true);
      expect(stringWidth(l)).toBeLessThanOrEqual(30);
    }
  });

  it('wrapMdSpans 不丢失宽字符与样式', () => {
    const spans = [{ text: '中文abc中文abc', style: { bold: true } }];
    const lines = wrapMdSpans(spans, 7);
    expect(lines.map((l) => l.map((s) => s.text).join('')).join('')).toBe('中文abc中文abc');
    for (const line of lines) {
      expect(stringWidth(line.map((s) => s.text).join(''))).toBeLessThanOrEqual(7);
      expect(line.every((s) => s.style.bold)).toBe(true);
    }
  });
});

describe('MarkdownView 渲染与 itemPlainLines 逐行一致', () => {
  const item: TranscriptItem = {
    id: 300,
    kind: 'assistant',
    text: SAMPLE,
  };

  for (const columns of [40, 60, 100]) {
    it(`assistant Markdown 条目 @ ${columns} 列`, () => {
      const lines = itemPlainLines(item, columns, false);
      expect(itemRows(item, columns, false)).toBe(lines.length);
      const rendered = stripAnsi(renderToString(h(ItemView, { item, expanded: false, columns }), { columns }))
        .split('\n')
        .map((l) => l.trimEnd());
      expect(lines.map((l) => l.trimEnd())).toEqual(rendered);
    });
  }

  it('MarkdownView 与 markdownPlainLines 行内容一致，布局 span 带正确样式', () => {
    const md = '## 标题\n\n**粗体** 与 `code`';
    const lines = layoutMarkdown(md, 60);
    expect(lines[0]![0]!.style.bold).toBe(true);
    expect(lines[0]![0]!.text).toBe('标题');
    const boldLine = lines.find((l) => l.some((s) => s.text.includes('粗体')))!;
    expect(boldLine.find((s) => s.text === '粗体')!.style.bold).toBe(true);
    expect(boldLine.find((s) => s.text === 'code')!.style.color).toBe('yellow');
    const raw = renderToString(h(MarkdownView, { text: md, columns: 60 }), { columns: 60 });
    const plain = stripAnsi(raw)
      .split('\n')
      .map((l) => l.trimEnd());
    expect(plain).toEqual(markdownPlainLines(md, 60).map((l) => l.trimEnd()));
    expect(layoutMarkdown('plain', 80)[0]![0]!.text).toBe('plain');
  });
});
