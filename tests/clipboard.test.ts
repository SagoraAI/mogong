import { describe, expect, it } from 'vitest';
import { type ClipboardDeps, copyToClipboard } from '../src/utils/clipboard.js';

interface Harness {
  deps: ClipboardDeps;
  writes: string[];
  runs: Array<{ cmd: string; args: string[]; input: string }>;
}

function harness(
  over: ClipboardDeps = {},
  available: string[] = [],
  runOk: (cmd: string) => boolean = () => true,
): Harness {
  const writes: string[] = [];
  const runs: Array<{ cmd: string; args: string[]; input: string }> = [];
  const deps: ClipboardDeps = {
    env: { PATH: '/usr/bin' },
    platform: 'linux',
    write: (s) => writes.push(s),
    hasCommand: (cmd) => available.includes(cmd),
    run: (cmd, args, input) => {
      runs.push({ cmd, args, input });
      return runOk(cmd);
    },
    ...over,
  };
  return { deps, writes, runs };
}

describe('copyToClipboard', () => {
  it('macOS 使用 pbcopy', () => {
    const h = harness({ platform: 'darwin' }, ['pbcopy']);
    expect(copyToClipboard('hello', h.deps)).toEqual({ method: 'native' });
    expect(h.runs).toEqual([{ cmd: 'pbcopy', args: [], input: 'hello' }]);
    expect(h.writes).toEqual([]);
  });

  it('Linux 按 wl-copy > xclip > xsel 顺序尝试本机工具', () => {
    const h = harness({ env: { PATH: '/usr/bin', WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' } }, ['wl-copy', 'xclip']);
    expect(copyToClipboard('x', h.deps)).toEqual({ method: 'native' });
    expect(h.runs[0]).toEqual({ cmd: 'wl-copy', args: [], input: 'x' });

    const h2 = harness({ env: { PATH: '/usr/bin', DISPLAY: ':0' } }, ['xclip', 'xsel'], (cmd) => cmd !== 'xclip');
    expect(copyToClipboard('y', h2.deps)).toEqual({ method: 'native' });
    expect(h2.runs.map((r) => r.cmd)).toEqual(['xclip', 'xsel']);
    expect(h2.runs[1]).toEqual({ cmd: 'xsel', args: ['--clipboard', '--input'], input: 'y' });
  });

  it('SSH 会话跳过本机工具，回退 OSC 52', () => {
    const h = harness({ env: { PATH: '/usr/bin', DISPLAY: ':0', SSH_CONNECTION: '1 2 3 4' } }, ['xclip']);
    expect(copyToClipboard('复制内容', h.deps)).toEqual({ method: 'osc52' });
    expect(h.runs).toEqual([]);
    const seq = h.writes[0]!;
    expect(seq.startsWith('\x1b]52;c;')).toBe(true);
    const b64 = seq.slice('\x1b]52;c;'.length, -2); // 去掉结尾 ESC \
    expect(Buffer.from(b64, 'base64').toString('utf8')).toBe('复制内容');
  });

  it('tmux 内写入 tmux paste buffer；失败时用 passthrough 包裹的 OSC 52', () => {
    const h = harness({ env: { PATH: '/usr/bin', TMUX: '/tmp/tmux-1000/default,1,0' } }, ['tmux']);
    expect(copyToClipboard('t', h.deps)).toEqual({ method: 'tmux-buffer' });
    expect(h.runs[0]).toEqual({ cmd: 'tmux', args: ['load-buffer', '-w', '-'], input: 't' });

    const h2 = harness({ env: { PATH: '/usr/bin', TMUX: '/tmp/tmux-1000/default,1,0' } }, ['tmux'], () => false);
    expect(copyToClipboard('u', h2.deps)).toEqual({ method: 'osc52' });
    expect(h2.writes[0]!.startsWith('\x1bPtmux;\x1b\x1b]52;c;')).toBe(true);
  });

  it('本机工具失败时回退 OSC 52', () => {
    const h = harness({ env: { PATH: '/usr/bin', DISPLAY: ':0' } }, ['xclip'], () => false);
    expect(copyToClipboard('z', h.deps)).toEqual({ method: 'osc52' });
    expect(h.writes.length).toBe(1);
  });
});
