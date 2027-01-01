import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { mergeSettings, type Settings } from '../src/config/settings.js';
import { setLocale } from '../src/i18n.js';
import { BalanceFetcher, parseBalanceResponse } from '../src/ui/statusline/balance.js';
import { formatBuiltinStatusLine } from '../src/ui/statusline/builtin.js';
import { normalizeCommandOutput, runStatusLineCommand } from '../src/ui/statusline/command.js';
import { StatusLineController, validateStatusLineSettings } from '../src/ui/statusline/controller.js';
import { buildStatusLinePayload, usageStats } from '../src/ui/statusline/payload.js';
import type { StatusLinePayload } from '../src/ui/statusline/types.js';

// 外部命令测试落到临时脚本文件，避免各平台 shell 的引号差异
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mogong-statusline-'));
let scriptSeq = 0;
function writeScript(body: string): string {
  const file = path.join(tmpDir, `script-${scriptSeq++}.cjs`);
  fs.writeFileSync(file, body, 'utf8');
  return file;
}
/** 用当前 node 执行脚本的 shell 命令（路径加引号，兼容含空格） */
function nodeCommand(script: string): string {
  return `"${process.execPath}" "${script}"`;
}
afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function makePayload(over: Partial<StatusLinePayload> = {}): StatusLinePayload {
  return {
    ...buildStatusLinePayload({
      version: '0.2.0',
      provider: 'deepseek',
      model: 'deepseek-flash',
      modelLabel: 'deepseek-flash',
      mode: 'default',
      sessionId: 'sess-1',
      busy: false,
      turnUsage: { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 500_000 },
      sessionUsage: { inputTokens: 2_000_000, outputTokens: 1_000_000, cacheReadTokens: 500_000 },
      context: { tokens: 64_000, window: 128_000 },
    }),
    ...over,
  };
}

describe('statusline / payload', () => {
  it('usageStats 按模型单价与币种给出费用与格式', () => {
    const stats = usageStats('deepseek-flash', { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 500_000 });
    expect(stats.currency).toBe('CNY');
    expect(stats.cost).toBeCloseTo(0.51, 6);
    expect(stats.costText).toBe('¥0.51');
    expect(stats.cacheHitRatio).toBeCloseTo(0.5, 6);
  });

  it('未收录单价的模型 cost 为 null，未知模型不显示费用', () => {
    const stats = usageStats('unknown-model-xyz', { inputTokens: 100, outputTokens: 10 });
    expect(stats.cost).toBeNull();
    expect(stats.costText).toBeNull();
  });

  it('buildStatusLinePayload 计算上下文占比并保留展示名', () => {
    const payload = makePayload();
    expect(payload.modelLabel).toBe('deepseek-flash');
    expect(payload.context.ratio).toBeCloseTo(0.5, 6);
    expect(payload.session.costText).toBeTruthy();
    expect(payload.notice).toBeNull();
    expect(payload.balance).toBeNull();
  });
});

describe('statusline / 内建 HUD', () => {
  it('单行输出：上下文占用、本轮费用、缓存命中、累计费用与会话 id', () => {
    setLocale('zh');
    const line = formatBuiltinStatusLine(makePayload());
    expect(line.split(' · ').slice(0, 3)).toEqual(['✻ mogong v0.2.0', 'deepseek/deepseek-flash', 'default']);
    expect(line).toContain('ctx 50%');
    expect(line).toContain('本轮 ¥0.51');
    expect(line).toContain('缓存 25%');
    expect(line).toContain('累计');
    expect(line.endsWith(' · sess-1')).toBe(true);
    expect(line).not.toContain('\n');
  });

  it('busy 时带运行中标记，且排在上下文占用之前', () => {
    setLocale('zh');
    const line = formatBuiltinStatusLine(makePayload({ busy: true }));
    const parts = line.split(' · ');
    expect(parts).toContain('esc 中断');
    expect(parts.indexOf('esc 中断')).toBeLessThan(parts.findIndex((p) => p.startsWith('ctx ')));
  });

  it('notice 存在时替换模式；有余额时追加余额段', () => {
    const payload = makePayload({
      notice: '已复制 3 字符',
      balance: { currency: 'CNY', total: 12.3, text: '¥12.30', updatedAt: 1 },
    });
    const line = formatBuiltinStatusLine(payload);
    expect(line).toContain('已复制 3 字符');
    expect(line).not.toContain('default');
    expect(line).toContain('余额 ¥12.30');
  });

  it('未知单价模型不出现费用段，无输入时不显示缓存命中', () => {
    const payload = buildStatusLinePayload({
      version: '0.2.0',
      provider: 'mock',
      model: 'mock',
      mode: 'plan',
      sessionId: 'sess-2',
      busy: false,
      turnUsage: { inputTokens: 0, outputTokens: 0 },
      sessionUsage: { inputTokens: 0, outputTokens: 0 },
      context: { tokens: 0, window: 128_000 },
    });
    const line = formatBuiltinStatusLine(payload);
    expect(line).not.toContain('本轮');
    expect(line).not.toContain('累计');
    expect(line).not.toContain('缓存');
    expect(line).not.toContain('余额');
    expect(line).toBe('✻ mogong v0.2.0 · mock/mock · plan · ctx 0% · sess-2');
  });

  it('英文 locale 使用英文标签', () => {
    setLocale('en');
    const line = formatBuiltinStatusLine(makePayload());
    expect(line).toContain('turn ¥0.51');
    expect(line).toContain('cache 25%');
    setLocale('zh');
  });
});

describe('statusline / 余额', () => {
  const raw = {
    is_available: true,
    balance_infos: [
      { currency: 'USD', total_balance: '3.50' },
      { currency: 'CNY', total_balance: '110.00' },
    ],
  };

  it('parseBalanceResponse 取匹配币种，解析字符串金额', () => {
    expect(parseBalanceResponse(raw, 'CNY')).toEqual({ currency: 'CNY', total: 110 });
    expect(parseBalanceResponse(raw, 'USD')).toEqual({ currency: 'USD', total: 3.5 });
    expect(parseBalanceResponse({ balance_infos: [{ currency: 'EUR', total_balance: '1' }] }, 'CNY')).toBeNull();
    expect(parseBalanceResponse({ nope: 1 }, 'CNY')).toBeNull();
    expect(parseBalanceResponse(null, 'CNY')).toBeNull();
  });

  it('BalanceFetcher 命中缓存不重复请求，过期后重取', async () => {
    let now = 1_000_000;
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(raw), { status: 200 }));
    const fetcher = new BalanceFetcher({
      apiUrl: 'https://example.test/balance',
      currency: 'CNY',
      apiKey: 'sk-test',
      cacheSeconds: 60,
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => now,
    });
    expect(fetcher.balance).toBeNull();
    expect(fetcher.isStale()).toBe(true);

    await fetcher.refresh();
    expect(fetcher.balance?.text).toBe('¥110.00');
    expect(fetcher.isStale()).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-test');

    now += 61_000;
    expect(fetcher.isStale()).toBe(true);
    await fetcher.refresh();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('BalanceFetcher 失败后保留旧值，并在退避期内不重试', async () => {
    let now = 2_000_000;
    let fail = false;
    const fetchMock = vi.fn(async () => {
      if (fail) return new Response('boom', { status: 500 });
      return new Response(JSON.stringify(raw), { status: 200 });
    });
    const fetcher = new BalanceFetcher({
      apiUrl: 'https://example.test/balance',
      currency: 'CNY',
      cacheSeconds: 0,
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => now,
    });
    await fetcher.refresh();
    expect(fetcher.balance?.total).toBe(110);

    fail = true;
    now += 1000;
    await expect(fetcher.refresh()).rejects.toThrow(/HTTP 500/);
    expect(fetcher.balance?.total).toBe(110);
    // 退避期内不再认为需要重试
    expect(fetcher.isStale()).toBe(false);
    now += 31_000;
    expect(fetcher.isStale()).toBe(true);
  });
});

describe('statusline / 外部命令', () => {
  it('normalizeCommandOutput 压成单行并去掉空行', () => {
    expect(normalizeCommandOutput('  a \n\n b\n')).toBe('a · b');
    expect(normalizeCommandOutput('   \n\n')).toBe('');
  });

  it('runStatusLineCommand 把状态 JSON 写进 stdin 并读回 stdout', async () => {
    const script = writeScript(
      'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>process.stdout.write("model="+JSON.parse(d).model))',
    );
    const res = await runStatusLineCommand(nodeCommand(script), makePayload(), { timeoutSeconds: 10 });
    expect(res).toEqual({ ok: true, text: 'model=deepseek-flash' });
  });

  it('退出码非 0 / 空输出 / 超时都返回 ok:false', async () => {
    const failed = await runStatusLineCommand(nodeCommand(writeScript('process.exit(3)')), makePayload(), {
      timeoutSeconds: 10,
    });
    expect(failed.ok).toBe(false);
    expect(failed.error).toBeTruthy();

    const blank = await runStatusLineCommand(nodeCommand(writeScript('')), makePayload(), { timeoutSeconds: 10 });
    expect(blank.ok).toBe(false);
    expect(blank.error).toContain('空输出');

    const slow = await runStatusLineCommand(nodeCommand(writeScript('setTimeout(()=>{}, 10000)')), makePayload(), {
      timeoutSeconds: 0.1,
    });
    expect(slow.ok).toBe(false);
    expect(slow.error).toContain('超时');
  });
});

describe('statusline / controller', () => {
  it('未配置时 mode=default，render 返回 null', () => {
    const c = new StatusLineController({});
    expect(c.mode).toBe('default');
    expect(c.render(makePayload())).toBeNull();
    c.dispose();
  });

  it('type=command 但缺 command 时回落默认状态栏并给出警告', () => {
    const c = new StatusLineController({ settings: { type: 'command' } });
    expect(c.mode).toBe('default');
    expect(c.render(makePayload())).toBeNull();
    expect(validateStatusLineSettings({ type: 'command' })).toHaveLength(1);
    expect(validateStatusLineSettings({ type: 'bogus' })).toHaveLength(1);
    expect(validateStatusLineSettings({ type: 'builtin', balance: {} })).toHaveLength(1);
    expect(validateStatusLineSettings(undefined)).toEqual([]);
    c.dispose();
  });

  it('内建 HUD 直接由 payload 渲染', () => {
    const c = new StatusLineController({ settings: { type: 'builtin' } });
    expect(c.mode).toBe('builtin');
    const text = c.render(makePayload());
    expect(text).toContain('mogong v0.2.0');
    expect(text).toContain('本轮 ¥0.51');
    c.dispose();
  });

  it('内建 HUD 配置 balance 时异步拉余额并经 onUpdate 触发重绘', async () => {
    const now = 5_000_000;
    const onUpdate = vi.fn();
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ balance_infos: [{ currency: 'CNY', total_balance: '88.00' }] }), {
          status: 200,
        }),
    );
    const c = new StatusLineController({
      settings: { balance: { apiUrl: 'https://example.test/balance', currency: 'CNY', cacheSeconds: 30 } },
      env: { DEEPSEEK_API_KEY: 'sk-from-env' },
      providerApiKeyEnv: 'DEEPSEEK_API_KEY',
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => now,
      onUpdate,
    });
    expect(c.mode).toBe('builtin');
    expect(c.render(makePayload())).not.toContain('余额');

    c.update(makePayload());
    await vi.waitFor(() => expect(onUpdate).toHaveBeenCalled());
    expect(c.render(makePayload())).toContain('余额 ¥88.00');

    // 缓存期内再次 update 不再发请求
    c.update(makePayload());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('内建 HUD 余额查询失败时提示一次且不抛错', async () => {
    const onWarn = vi.fn();
    const fetchMock = vi.fn(async () => new Response('nope', { status: 401 }));
    const c = new StatusLineController({
      settings: { balance: { apiUrl: 'https://example.test/balance' } },
      fetchImpl: fetchMock as unknown as typeof fetch,
      onWarn,
    });
    c.update(makePayload());
    await vi.waitFor(() => expect(onWarn).toHaveBeenCalled());
    expect(onWarn.mock.calls[0]?.[0]).toContain('余额查询失败');
    expect(c.render(makePayload())).not.toContain('余额');
    c.dispose();
  });

  it('command 模式：输出未就绪时回退默认状态栏，就绪后显示命令输出', async () => {
    const onUpdate = vi.fn();
    const script = writeScript(
      `const payload = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));\nprocess.stdout.write('cmd-status ' + payload.model + '\\n');`,
    );
    const c = new StatusLineController({
      settings: { type: 'command', command: nodeCommand(script), timeout: 10 },
      onUpdate,
    });
    expect(c.mode).toBe('command');
    expect(c.render(makePayload())).toBeNull();

    c.update(makePayload());
    await vi.waitFor(() => expect(onUpdate).toHaveBeenCalled());
    expect(c.render(makePayload())).toBe('cmd-status deepseek-flash');
    c.dispose();
  });

  it('command 模式：命令失败时保留上次成功文本并提示一次', async () => {
    const onWarn = vi.fn();
    const c = new StatusLineController({
      settings: { type: 'command', command: nodeCommand(writeScript('process.exit(2)')), timeout: 10 },
      onWarn,
    });
    c.update(makePayload());
    await vi.waitFor(() => expect(onWarn).toHaveBeenCalled());
    expect(onWarn).toHaveBeenCalledTimes(1);
    expect(c.render(makePayload())).toBeNull();
    c.dispose();
  });

  it('command 模式：状态变化才重跑，refreshInterval 到期也会重跑', async () => {
    let now = 9_000_000;
    // 计数文件：每次运行输出递增的 run-N，便于区分是否重跑
    const counterFile = path.join(tmpDir, 'counter.txt');
    fs.writeFileSync(counterFile, '0', 'utf8');
    const script = writeScript(
      `const fs = require('node:fs');
const f = ${JSON.stringify(counterFile)};
const n = Number(fs.readFileSync(f, 'utf8')) + 1;
fs.writeFileSync(f, String(n));
process.stdout.write('run-' + n);`,
    );
    const onUpdate = vi.fn();
    const c = new StatusLineController({
      settings: { type: 'command', command: nodeCommand(script), timeout: 10, refreshInterval: 5 },
      onUpdate,
      now: () => now,
    });
    c.update(makePayload());
    await vi.waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
    expect(c.render(makePayload())).toBe('run-1');

    // 同一状态、未到间隔：不重跑
    c.update(makePayload());
    await new Promise((r) => setTimeout(r, 300));
    expect(onUpdate).toHaveBeenCalledTimes(1);

    // 间隔到期后即使状态不变也重跑
    now += 6_000;
    c.update(makePayload());
    await vi.waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(2));
    expect(c.render(makePayload())).toBe('run-2');
    c.dispose();
  });
});

describe('statusline / 配置合并', () => {
  it('mergeSettings 逐字段合并 statusLine 与 balance', () => {
    const base: Settings = {
      statusLine: { type: 'builtin', balance: { apiUrl: 'https://a.test/balance', currency: 'CNY' } },
    };
    const next: Settings = { statusLine: { balance: { apiUrl: 'https://b.test/balance', cacheSeconds: 60 } } };
    const merged = mergeSettings(base, next);
    expect(merged.statusLine?.type).toBe('builtin');
    expect(merged.statusLine?.balance).toEqual({ apiUrl: 'https://b.test/balance', currency: 'CNY', cacheSeconds: 60 });
  });
});
