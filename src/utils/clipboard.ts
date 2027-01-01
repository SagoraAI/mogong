import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export type ClipboardMethod = 'native' | 'tmux-buffer' | 'osc52';

export interface ClipboardResult {
  method: ClipboardMethod;
}

export interface ClipboardDeps {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** 写入终端序列（OSC 52）的出口，默认 process.stdout.write */
  write?: (data: string) => void;
  /** 运行外部命令并把 text 作为 stdin；返回是否成功 */
  run?: (cmd: string, args: string[], input: string) => boolean;
  /** 判断 PATH 中是否存在可执行文件 */
  hasCommand?: (cmd: string, env: NodeJS.ProcessEnv) => boolean;
}

function defaultHasCommand(cmd: string, env: NodeJS.ProcessEnv): boolean {
  const pathValue = env.PATH ?? '';
  for (const dir of pathValue.split(path.delimiter)) {
    if (!dir) continue;
    const full = path.join(dir, cmd);
    try {
      fs.accessSync(full, fs.constants.X_OK);
      if (fs.statSync(full).isFile()) return true;
    } catch {
      // 继续找下一个目录
    }
  }
  return false;
}

function defaultRun(cmd: string, args: string[], input: string): boolean {
  const result = spawnSync(cmd, args, {
    input,
    timeout: 2000,
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  return result.status === 0;
}

function osc52Sequence(text: string): string {
  const encoded = Buffer.from(text, 'utf8').toString('base64');
  return `\x1b]52;c;${encoded}\x1b\\`;
}

/**
 * 复制文本到剪贴板：
 * 1) 本机（非 SSH）优先调用系统工具：macOS pbcopy、Windows clip、Linux wl-copy / xclip / xsel
 * 2) tmux 内：写入 tmux paste buffer（前缀 + ] 粘贴）
 * 3) 兜底：通过终端 OSC 52 写入（tmux 下用 DCS passthrough 包裹）
 */
export function copyToClipboard(text: string, deps: ClipboardDeps = {}): ClipboardResult {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const write = deps.write ?? ((data: string) => process.stdout.write(data));
  const run = deps.run ?? defaultRun;
  const hasCommand = deps.hasCommand ?? defaultHasCommand;
  const isSsh = Boolean(env.SSH_CONNECTION || env.SSH_TTY || env.SSH_CLIENT);

  if (!isSsh) {
    if (platform === 'darwin' && hasCommand('pbcopy', env)) {
      if (run('pbcopy', [], text)) return { method: 'native' };
    } else if (platform === 'win32') {
      if (run('clip', [], text)) return { method: 'native' };
    } else if (platform === 'linux') {
      const nativeTools: Array<[string, string[]]> = [];
      // wl-copy 在无 Wayland 时也会快速失败，因此只要可用就优先尝试（WAYLAND_DISPLAY 可能未导出）
      if (hasCommand('wl-copy', env)) nativeTools.push(['wl-copy', []]);
      if (env.DISPLAY && hasCommand('xclip', env)) nativeTools.push(['xclip', ['-selection', 'clipboard']]);
      if (env.DISPLAY && hasCommand('xsel', env)) nativeTools.push(['xsel', ['--clipboard', '--input']]);
      for (const [cmd, args] of nativeTools) {
        if (run(cmd, args, text)) return { method: 'native' };
      }
    }
  }

  if (env.TMUX && hasCommand('tmux', env)) {
    if (run('tmux', ['load-buffer', '-w', '-'], text) || run('tmux', ['load-buffer', '-'], text)) {
      return { method: 'tmux-buffer' };
    }
  }

  const seq = osc52Sequence(text);
  if (env.TMUX) {
    // tmux passthrough：ESC 需要双写
    write(`\x1bPtmux;${seq.replaceAll('\x1b', '\x1b\x1b')}\x1b\\`);
  } else {
    write(seq);
  }
  return { method: 'osc52' };
}

export interface ClipboardReadDeps {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** 运行读取命令并返回 stdout；失败返回 undefined */
  run?: (cmd: string, args: string[]) => string | undefined;
  /** 判断 PATH 中是否存在可执行文件 */
  hasCommand?: (cmd: string, env: NodeJS.ProcessEnv) => boolean;
}

function defaultRunRead(cmd: string, args: string[]): string | undefined {
  const result = spawnSync(cmd, args, {
    timeout: 2000,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  if (result.status !== 0 || typeof result.stdout !== 'string') return undefined;
  return result.stdout;
}

/**
 * 读取系统剪贴板文本（Ctrl+V 粘贴用）。
 * 优先本机工具：macOS pbpaste、Windows powershell Get-Clipboard、Linux wl-paste / xclip / xsel。
 */
export function readClipboardText(deps: ClipboardReadDeps = {}): string | undefined {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const run = deps.run ?? defaultRunRead;
  const hasCommand = deps.hasCommand ?? defaultHasCommand;
  const attempts: Array<[string, string[]]> = [];
  if (platform === 'darwin') {
    if (hasCommand('pbpaste', env)) attempts.push(['pbpaste', []]);
  } else if (platform === 'win32') {
    attempts.push(['powershell', ['-NoProfile', '-Command', 'Get-Clipboard -Raw']]);
  } else if (platform === 'linux') {
    if (hasCommand('wl-paste', env)) attempts.push(['wl-paste', ['--no-newline']]);
    if (env.DISPLAY && hasCommand('xclip', env)) attempts.push(['xclip', ['-selection', 'clipboard', '-o']]);
    if (env.DISPLAY && hasCommand('xsel', env)) attempts.push(['xsel', ['--clipboard', '--output']]);
  }
  for (const [cmd, args] of attempts) {
    const out = run(cmd, args);
    if (out !== undefined) return out.replace(/\r?\n$|\r$/, '');
  }
  return undefined;
}
