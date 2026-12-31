import { renderToString } from 'ink';
import React from 'react';
import { describe, expect, it } from 'vitest';
import { ItemView, itemPlainLines, itemRows, type TranscriptItem } from '../src/ui/components.js';
import { stripAnsi } from '../src/ui/selection.js';

const h = React.createElement;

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
    preview: ['hello', 'second line 中文预览内容第二行也长一点看看换行行为'],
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
    preview: ['42 backend.rs', '10 encoder.rs'],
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
    preview: ['(无输出)'],
    durationMs: 0,
  },
];

describe('itemPlainLines 与 ItemView 渲染逐行一致', () => {
  for (const columns of [40, 60, 100]) {
    for (const item of items) {
      it(`${item.kind}#${item.id} @ ${columns} 列`, () => {
        const lines = itemPlainLines(item, columns);
        expect(itemRows(item, columns)).toBe(lines.length);
        const rendered = stripAnsi(renderToString(h(ItemView, { item }), { columns }))
          .split('\n')
          .map((l) => l.trimEnd());
        // wrapAnsi(trim:false) 会在换行处保留行尾空格，Ink 输出时去掉行尾空白；比较时统一去掉
        expect(lines.map((l) => l.trimEnd())).toEqual(rendered);
      });
    }
  }
});
