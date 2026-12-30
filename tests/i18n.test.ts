import { afterEach, describe, expect, it } from 'vitest';
import { getLocale, resolveLocale, setLocale, t } from '../src/i18n.js';

afterEach(() => {
  setLocale('zh');
});

describe('i18n 语言解析与文案', () => {
  it('resolveLocale：settings.language 优先于 MOGONG_LANG，默认 zh', () => {
    expect(resolveLocale(undefined, {})).toBe('zh');
    expect(resolveLocale(undefined, { MOGONG_LANG: 'en' })).toBe('en');
    expect(resolveLocale(undefined, { MOGONG_LANG: 'en-US' })).toBe('en');
    expect(resolveLocale(undefined, { MOGONG_LANG: 'zh-CN' })).toBe('zh');
    expect(resolveLocale({ language: 'en' }, { MOGONG_LANG: 'zh' })).toBe('en');
    expect(resolveLocale({ language: 'zh' }, { MOGONG_LANG: 'en' })).toBe('zh');
    expect(resolveLocale(undefined, { MOGONG_LANGUAGE: 'en' })).toBe('en');
  });

  it('t() 按当前语言取文案并替换参数', () => {
    expect(getLocale()).toBe('zh');
    expect(t('args.unknown', { arg: '--x' })).toContain('未知参数');
    setLocale('en');
    expect(getLocale()).toBe('en');
    expect(t('args.unknown', { arg: '--x' })).toBe('Unknown option: --x (see --help)');
    expect(t('cli.mcpConnected', { name: 'echo', count: 2 })).toBe('● echo  connected (2 tools)');
    setLocale('zh');
    expect(t('cli.mcpConnected', { name: 'echo', count: 2 })).toBe('● echo  已连接（2 个工具）');
  });
});
