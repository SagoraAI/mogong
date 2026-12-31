import { renderToString } from 'ink';
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../src/i18n.js';
import { formatElapsedSeconds, type LiveState, LiveView, liveRows, RunningStatus } from '../src/ui/components.js';

const h = React.createElement;

afterEach(() => {
  setLocale('zh');
});

describe('运行中实时状态行', () => {
  it('formatElapsedSeconds 格式化秒/分', () => {
    expect(formatElapsedSeconds(0)).toBe('0s');
    expect(formatElapsedSeconds(5999)).toBe('5s');
    expect(formatElapsedSeconds(60000)).toBe('1m0s');
    expect(formatElapsedSeconds(125000)).toBe('2m5s');
  });

  it('RunningStatus 渲染旋转动词、用时、tokens、思考用时（中/英）', () => {
    setLocale('zh');
    const zh = renderToString(
      h(RunningStatus, { columns: 80, spinnerFrame: 0, elapsedMs: 0, outputTokens: 0, thoughtMs: null }),
      { columns: 80 },
    );
    expect(zh).toContain('思考中…');
    expect(zh).toContain('(0s · ↓ 0 tokens)');

    const zh2 = renderToString(
      h(RunningStatus, { columns: 80, spinnerFrame: 0, elapsedMs: 3100, outputTokens: 12, thoughtMs: 3000 }),
      { columns: 80 },
    );
    expect(zh2).toContain('酝酿中…');
    expect(zh2).toContain('(3s · ↓ 12 tokens · 思考 3s)');

    setLocale('en');
    const en = renderToString(
      h(RunningStatus, { columns: 100, spinnerFrame: 0, elapsedMs: 6000, outputTokens: 971, thoughtMs: 3000 }),
      { columns: 100 },
    );
    expect(en).toContain('Metamorphosing…');
    expect(en).toContain('(6s · ↓ 971 tokens · thought for 3s)');

    // 思考不足 1 秒不显示 thought 片段
    const quick = renderToString(
      h(RunningStatus, { columns: 100, spinnerFrame: 0, elapsedMs: 1000, outputTokens: 5, thoughtMs: 400 }),
      { columns: 100 },
    );
    expect(quick).not.toContain('thought');
    expect(quick).toContain('(1s · ↓ 5 tokens)');
  });

  it('liveRows 与 LiveView 渲染行数一致（Bash description + $ command 预览）', () => {
    const live: LiveState = {
      assistantText: '回复中',
      thinking: '思考内容',
      tool: {
        name: 'Bash',
        summary: 'desc — cmd',
        description: 'Listing x86 backend compiler functions',
        command: 'wc -l backend.rs encoder.rs',
      },
    };
    for (const columns of [40, 80]) {
      const out = renderToString(h(LiveView, { live }), { columns });
      expect(liveRows(live, 0, columns)).toBe(out.split('\n').length);
    }
    const wide = renderToString(h(LiveView, { live }), { columns: 80 });
    expect(wide).toContain('● Listing x86 backend compiler functions');
    expect(wide).toContain('  ⎿ $ wc -l backend.rs encoder.rs');
    // 无 description 时沿用 name(summary)，不显示 $ 预览
    const plain: LiveState = {
      assistantText: '',
      thinking: '',
      tool: { name: 'Bash', summary: 'echo hi', command: 'echo hi' },
    };
    const out2 = renderToString(h(LiveView, { live: plain }), { columns: 80 });
    expect(out2).toContain('Bash(echo hi)');
    expect(out2).not.toContain('$ echo hi');
    expect(liveRows(plain, 0, 80)).toBe(out2.split('\n').length);
  });
});
