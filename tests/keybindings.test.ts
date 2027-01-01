import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Key } from 'ink';
import { describe, expect, it } from 'vitest';
import { MODE_CYCLE, nextPermissionMode } from '../src/permissions/engine.js';
import { historyMatches, historySearchHeader, wrapMatchIndex } from '../src/ui/history-search.js';
import {
  chordToDisplayString,
  createKeybindingResolver,
  DEFAULT_BINDINGS,
  expandHint,
  getKeybindingsPath,
  isKeybindingAction,
  isKeybindingContext,
  loadKeybindings,
  parseBindings,
  parseChord,
  parseKeystroke,
  runInBackgroundHint,
} from '../src/ui/keybindings/index.js';

function inkKey(partial: Partial<Key> = {}): Key {
  return {
    upArrow: false,
    downArrow: false,
    leftArrow: false,
    rightArrow: false,
    pageDown: false,
    pageUp: false,
    home: false,
    end: false,
    return: false,
    escape: false,
    ctrl: false,
    shift: false,
    tab: false,
    backspace: false,
    delete: false,
    meta: false,
    super: false,
    ...partial,
  } as Key;
}

function resolveDefault(
  input: string,
  key: Partial<Key>,
  contexts: Parameters<ReturnType<typeof createKeybindingResolver>['resolve']>[2],
) {
  const resolver = createKeybindingResolver({ bindings: parseBindings(DEFAULT_BINDINGS), warnings: [] });
  return resolver.resolve(input, inkKey(key), contexts);
}

describe('键位解析与默认绑定', () => {
  it('parseKeystroke / parseChord 支持修饰键别名与和弦', () => {
    expect(parseKeystroke('ctrl+shift+c')).toMatchObject({ key: 'c', ctrl: true, shift: true });
    expect(parseKeystroke('meta+p')).toMatchObject({ key: 'p', meta: true });
    expect(parseKeystroke('alt+p')).toMatchObject({ key: 'p', alt: true });
    expect(parseKeystroke('esc')).toMatchObject({ key: 'escape' });
    expect(parseKeystroke('esc')).not.toHaveProperty('meta', true);
    expect(parseKeystroke('space')).toMatchObject({ key: ' ' });
    expect(parseKeystroke('return')).toMatchObject({ key: 'enter' });
    const chord = parseChord('ctrl+x ctrl+e');
    expect(chord).toHaveLength(2);
    expect(chordToDisplayString(chord)).toBe('ctrl+x ctrl+e');
    expect(chordToDisplayString(parseChord('shift+tab'))).toBe('shift+tab');
    expect(chordToDisplayString(parseChord('esc'))).toBe('Esc');
  });

  it('默认绑定：Global / Chat / Scroll / Task / Transcript / HistorySearch', () => {
    expect(resolveDefault('t', { ctrl: true }, ['Global'])).toEqual({ type: 'match', action: 'app:toggleTodos' });
    expect(resolveDefault('l', { ctrl: true }, ['Global'])).toEqual({ type: 'match', action: 'app:redraw' });
    expect(resolveDefault('o', { ctrl: true }, ['Global'])).toEqual({ type: 'match', action: 'app:toggleTranscript' });
    expect(resolveDefault('r', { ctrl: true }, ['Global'])).toEqual({ type: 'match', action: 'history:search' });
    expect(resolveDefault('c', { ctrl: true, shift: true }, ['Global'])).toEqual({
      type: 'match',
      action: 'selection:copy',
    });
    expect(resolveDefault('', { tab: true, shift: true }, ['Chat'])).toEqual({
      type: 'match',
      action: 'chat:cycleMode',
    });
    expect(resolveDefault('', { tab: true }, ['Chat'])).toEqual({ type: 'none' });
    expect(resolveDefault('p', { meta: true }, ['Chat'])).toEqual({ type: 'match', action: 'chat:modelPicker' });
    expect(resolveDefault('b', { ctrl: true }, ['Task'])).toEqual({ type: 'match', action: 'task:background' });
    expect(resolveDefault('', { pageUp: true }, ['Scroll'])).toEqual({ type: 'match', action: 'scroll:pageUp' });
    expect(resolveDefault('', { home: true, ctrl: true }, ['Scroll'])).toEqual({ type: 'match', action: 'scroll:top' });
    expect(resolveDefault('e', { ctrl: true }, ['Transcript'])).toEqual({
      type: 'match',
      action: 'transcript:toggleShowAll',
    });
    expect(resolveDefault('q', {}, ['Transcript'])).toEqual({ type: 'match', action: 'transcript:exit' });
    // Chat 与 Transcript 同时激活时，Transcript 的 Esc 覆盖 Chat 的 Esc
    expect(resolveDefault('', { escape: true }, ['Chat', 'Transcript'])).toEqual({
      type: 'match',
      action: 'transcript:exit',
    });
    expect(resolveDefault('', { escape: true }, ['Chat'])).toEqual({ type: 'match', action: 'chat:cancel' });
    expect(resolveDefault('r', { ctrl: true }, ['HistorySearch'])).toEqual({
      type: 'match',
      action: 'historySearch:next',
    });
    expect(resolveDefault('', { escape: true }, ['HistorySearch'])).toEqual({
      type: 'match',
      action: 'historySearch:accept',
    });
    expect(resolveDefault('', { return: true }, ['HistorySearch'])).toEqual({
      type: 'match',
      action: 'historySearch:execute',
    });
    expect(resolveDefault('c', { ctrl: true }, ['HistorySearch'])).toEqual({
      type: 'match',
      action: 'historySearch:cancel',
    });
  });

  it('多键和弦：前缀返回 chord_started，完整匹配返回动作', () => {
    const result = loadKeybindings('/nonexistent/keybindings.json');
    const resolver = createKeybindingResolver({
      bindings: [
        ...result.bindings,
        ...parseBindings([{ context: 'Global', bindings: { 'ctrl+x ctrl+e': 'app:redraw' } }]),
      ],
      warnings: [],
    });
    expect(resolver.resolve('x', inkKey({ ctrl: true }), ['Global'])).toMatchObject({ type: 'chord_started' });
    expect(resolver.resolve('e', inkKey({ ctrl: true }), ['Global'])).toEqual({ type: 'match', action: 'app:redraw' });
    expect(resolver.resolve('t', inkKey({ ctrl: true }), ['Global'])).toEqual({
      type: 'match',
      action: 'app:toggleTodos',
    });
  });

  it('用户 keybindings.json：覆盖、解绑（null）、保留键与错误校验', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mogong-kb-'));
    try {
      const file = path.join(dir, 'keybindings.json');
      writeFileSync(
        file,
        JSON.stringify([
          {
            context: 'Global',
            bindings: {
              'ctrl+t': null,
              'ctrl+y': 'app:toggleTodos',
              'ctrl+c': 'app:exit',
              'ctrl++': 'app:redraw',
              'ctrl+k': 'not:an:action',
            },
          },
          { context: 'Nope', bindings: { 'ctrl+z': 'app:redraw' } },
        ]),
      );
      const loaded = loadKeybindings(file);
      expect(loaded.warnings.map((w) => w.type).sort()).toEqual(
        ['invalid_action', 'invalid_context', 'parse_error', 'reserved'].sort(),
      );
      const resolver = createKeybindingResolver(loaded);
      // 解绑
      expect(resolver.resolve('t', inkKey({ ctrl: true }), ['Global'])).toEqual({ type: 'unbound' });
      // 用户新增
      expect(resolver.resolve('y', inkKey({ ctrl: true }), ['Global'])).toEqual({
        type: 'match',
        action: 'app:toggleTodos',
      });
      // 保留键 ctrl+c 不可重绑
      expect(resolver.resolve('c', inkKey({ ctrl: true }), ['Global'])).toEqual({
        type: 'match',
        action: 'app:interrupt',
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('非法 JSON / 非数组配置回退默认并给出警告', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mogong-kb-'));
    try {
      const bad = path.join(dir, 'bad.json');
      writeFileSync(bad, '{oops');
      const loaded = loadKeybindings(bad);
      expect(loaded.warnings[0]!.type).toBe('parse_error');
      expect(loaded.bindings.length).toBe(parseBindings(DEFAULT_BINDINGS).length);
      const obj = path.join(dir, 'obj.json');
      writeFileSync(obj, '{"foo": 1}');
      expect(loadKeybindings(obj).warnings[0]!.type).toBe('parse_error');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('默认配置路径位于 MOGONG_HOME 下', () => {
    const old = process.env.MOGONG_HOME;
    process.env.MOGONG_HOME = '/tmp/mogong-kb-test-home';
    try {
      expect(getKeybindingsPath()).toBe(path.join(path.resolve('/tmp/mogong-kb-test-home'), 'keybindings.json'));
    } finally {
      if (old === undefined) delete process.env.MOGONG_HOME;
      else process.env.MOGONG_HOME = old;
    }
  });
});

describe('Ctrl+R 历史搜索与权限模式循环', () => {
  it('historyMatches 不区分大小写、最新在前，空查询返回全部', () => {
    const history = ['git status', 'npm test', 'Git log'];
    expect(historyMatches(history, '')).toEqual([2, 1, 0]);
    expect(historyMatches(history, 'git')).toEqual([2, 0]);
    expect(historyMatches(history, 'TEST')).toEqual([1]);
    expect(historyMatches(history, 'zzz')).toEqual([]);
    expect(wrapMatchIndex(3, 0)).toBe(0);
    expect(wrapMatchIndex(3, 3)).toBe(0);
    expect(wrapMatchIndex(3, -1)).toBe(2);
    expect(wrapMatchIndex(0, 5)).toBe(0);
    expect(historySearchHeader('(reverse-i-search) ', 'git', 'git status', '(no matches)')).toBe(
      "(reverse-i-search) `git': git status",
    );
    expect(historySearchHeader('(reverse-i-search) ', 'x', undefined, '(no matches)')).toBe(
      "(reverse-i-search) `x': (no matches)",
    );
  });

  it('Shift+Tab 权限模式循环：default → acceptEdits → plan → default（跳过 bypassPermissions）', () => {
    expect(MODE_CYCLE).toEqual(['default', 'acceptEdits', 'plan']);
    expect(nextPermissionMode('default')).toBe('acceptEdits');
    expect(nextPermissionMode('acceptEdits')).toBe('plan');
    expect(nextPermissionMode('plan')).toBe('default');
    expect(nextPermissionMode('bypassPermissions')).toBe('default');
  });

  it('runInBackgroundHint：tmux 内提示按两次 ctrl+b', () => {
    expect(runInBackgroundHint('ctrl+b', false)).toBe('(ctrl+b to run in background)');
    expect(runInBackgroundHint('ctrl+b', true)).toBe('(ctrl+b ctrl+b (twice) to run in background)');
    expect(runInBackgroundHint('alt+b', true)).toBe('(alt+b to run in background)');
  });

  it('expandHint / schema：展开提示反映自定义键位，动作与上下文可校验', () => {
    expect(expandHint('ctrl+o')).toBe('(ctrl+o 展开)');
    expect(expandHint('alt+o')).toBe('(alt+o 展开)');
    expect(isKeybindingAction('app:toggleTranscript')).toBe(true);
    expect(isKeybindingAction('nope')).toBe(false);
    expect(isKeybindingContext('Transcript')).toBe(true);
    expect(isKeybindingContext('Nope')).toBe(false);
  });
});
