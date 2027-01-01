import { renderToString } from 'ink';
import React from 'react';
import stringWidth from 'string-width';
import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../src/i18n.js';
import {
  BASH_PREVIEW_MAX_LINES,
  formatElapsedSeconds,
  type LiveState,
  LiveView,
  liveBashCommandLines,
  liveRows,
  RunningStatus,
  TIP_COUNT,
  TIP_ROWS,
  TipLine,
} from '../src/ui/components.js';
import { stripAnsi } from '../src/ui/selection.js';

const h = React.createElement;

afterEach(() => {
  setLocale('zh');
});

describe('运行中实时状态行', () => {
  it('formatElapsedSeconds 格式化秒/分', () => {
    expect(formatElapsedSeconds(0)).toBe('0s');
    expect(formatElapsedSeconds(5999)).toBe('5s');
    expect(formatElapsedSeconds(60000)).toBe('1m 0s');
    expect(formatElapsedSeconds(125000)).toBe('2m 5s');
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
    expect(en).toContain('Actualizing…');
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
      const out = renderToString(h(LiveView, { live, columns }), { columns });
      expect(liveRows(live, 0, columns)).toBe(out.split('\n').length);
    }
    const wide = renderToString(h(LiveView, { live, columns: 80 }), { columns: 80 });
    expect(wide).toContain('● Listing x86 backend compiler functions');
    expect(wide).toContain('  ⎿  $ wc -l backend.rs encoder.rs');
    // 无 description 时沿用 name(summary)，不显示 $ 预览
    const plain: LiveState = {
      assistantText: '',
      thinking: '',
      tool: { name: 'Bash', summary: 'echo hi', command: 'echo hi' },
    };
    const out2 = renderToString(h(LiveView, { live: plain, columns: 80 }), { columns: 80 });
    expect(out2).toContain('Bash(echo hi)');
    expect(out2).not.toContain('$ echo hi');
    expect(liveRows(plain, 0, 80)).toBe(out2.split('\n').length);

    // 折叠会话显示下隐藏流式思考文本（只保留运行状态行）
    const thinkingOnly: LiveState = { assistantText: '', thinking: '思考中', tool: null };
    const hidden = renderToString(h(LiveView, { live: thinkingOnly, columns: 80, showThinking: false }), {
      columns: 80,
    });
    expect(hidden.trim()).toBe('');
    expect(liveRows(thinkingOnly, 0, 80, undefined, false)).toBe(0);
    const shown = renderToString(h(LiveView, { live: thinkingOnly, columns: 80, showThinking: true }), {
      columns: 80,
    });
    expect(shown).toContain('思考中');
    expect(liveRows(thinkingOnly, 0, 80, undefined, true)).toBe(shown.split('\n').length);
  });

  it('运行中 Bash 标题显示已用时，命令预览多行缩进/截断并带 … (用时)', () => {
    const now = 1_000_000;
    const command = [
      "python3 - <<'PY'",
      'import time, pathlib, sys',
      'p = 1',
      'deadline = 2',
      'while time.time()<deadline:',
      '    pass',
      'PY',
    ].join('\n');
    const live: LiveState = {
      assistantText: '',
      thinking: '',
      tool: {
        name: 'Bash',
        summary: 'desc',
        description: 'Waiting for residual A/B benchmarks and showing results',
        command,
        startedAt: now - 259_000,
      },
    };
    for (const columns of [50, 80, 120]) {
      const out = renderToString(h(LiveView, { live, columns, now }), { columns });
      expect(liveRows(live, 0, columns, now)).toBe(out.split('\n').length);
    }
    const rendered = renderToString(h(LiveView, { live, columns: 80, now }), { columns: 80 });
    const lines = stripAnsi(rendered)
      .split('\n')
      .map((l) => l.trimEnd());
    // 第 0 行是 marginTop 空行
    expect(lines[0]).toBe('');
    expect(lines[1]).toBe('● Waiting for residual A/B benchmarks and showing results · 4m 19s');
    expect(lines[2]).toBe("  ⎿  $ python3 - <<'PY'");
    expect(lines[3]).toBe('     import time, pathlib, sys');
    expect(lines.length).toBe(3 + BASH_PREVIEW_MAX_LINES);
    // 超过 5 行：末行截断并附加 … (用时)；下方显示 Ctrl+B 转后台提示
    expect(lines[lines.length - 2]).toMatch(/^ {5}while time\.time\(\)<deadline:… \(4m 19s\)$/);
    expect(lines[lines.length - 1]).toBe('     (ctrl+b to run in background)');

    // 不足 1 秒不显示标题用时；单行命令超宽按列宽截断
    const shortLive: LiveState = {
      assistantText: '',
      thinking: '',
      tool: { name: 'Bash', summary: 's', description: 'd', command: 'x'.repeat(200), startedAt: now - 400 },
    };
    const shortOut = renderToString(h(LiveView, { live: shortLive, columns: 40, now }), { columns: 40 });
    expect(shortOut).not.toContain(' · 0s');
    const preview = liveBashCommandLines('x'.repeat(200), 40);
    expect(preview).toHaveLength(1);
    expect(stringWidth(preview[0]!)).toBeLessThanOrEqual(40);
    expect(preview[0]!.endsWith('…')).toBe(true);
  });

  it('TipLine 轮换显示单行提示，超宽截断（中/英）', () => {
    expect(TIP_ROWS).toBe(1);
    for (const columns of [30, 80]) {
      for (let i = 0; i < TIP_COUNT; i++) {
        const out = stripAnsi(renderToString(h(TipLine, { columns, index: i }), { columns }));
        const lines = out.split('\n').filter((l) => l.length > 0);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain('提示：');
        expect(stringWidth(lines[0]!)).toBeLessThanOrEqual(columns);
      }
    }
    setLocale('en');
    const en = stripAnsi(renderToString(h(TipLine, { columns: 80, index: 0 }), { columns: 80 }));
    expect(en).toContain('Tip:');
    // index 取模回绕
    const wrapped = stripAnsi(renderToString(h(TipLine, { columns: 80, index: TIP_COUNT }), { columns: 80 }));
    expect(wrapped).toBe(stripAnsi(renderToString(h(TipLine, { columns: 80, index: 0 }), { columns: 80 })));
  });
});
