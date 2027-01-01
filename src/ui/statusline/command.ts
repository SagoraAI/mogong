import { type ChildProcess, spawn } from 'node:child_process';
import type { StatusLinePayload } from './types.js';

export const DEFAULT_COMMAND_TIMEOUT_SECONDS = 3;
const MAX_STDOUT_CHARS = 4000;
const MAX_STDERR_CHARS = 500;

export interface StatusLineCommandResult {
  ok: boolean;
  /** 成功时：stdout 归一化后的单行文本 */
  text?: string;
  /** 失败时：错误原因（退出码 / stderr / 超时 / 空输出） */
  error?: string;
}

export interface StatusLineCommandOptions {
  timeoutSeconds?: number;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

/** 杀掉子进程及其派生的进程（POSIX 靠进程组，Windows 用 taskkill /T） */
function killTree(child: ChildProcess): void {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } catch {
      child.kill('SIGKILL');
    }
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // 进程已退出
    }
  }
}

/** 把多行输出归一化为单行状态行文本（状态行固定占一行，多行会破坏视口行数计算） */
export function normalizeCommandOutput(stdout: string): string {
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join(' · ');
}

/**
 * 用 shell 跑外部状态行命令：stdin 收到状态 JSON，stdout 的一行（或多行压成一行）作为状态行。
 * 不抛错：失败一律通过返回值的 `ok/error` 表达，调用方据此回退默认状态栏。
 */
export function runStatusLineCommand(
  command: string,
  payload: StatusLinePayload,
  opts: StatusLineCommandOptions = {},
): Promise<StatusLineCommandResult> {
  const timeoutMs = Math.max(1, (opts.timeoutSeconds ?? DEFAULT_COMMAND_TIMEOUT_SECONDS) * 1000);
  return new Promise<StatusLineCommandResult>((resolve) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const finish = (result: StatusLineCommandResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const child =
      process.platform === 'win32'
        ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${command}"`], {
            cwd: opts.cwd,
            env: opts.env ?? process.env,
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
            // cmd.exe 的参数拼装由 /s 负责：Node 默认会给参数加引号并把内部的 "
            // 转义成 \"，导致命令里的引号变成字面量（如带空格的路径）。
            windowsVerbatimArguments: true,
          })
        : spawn('sh', ['-c', command], {
            cwd: opts.cwd,
            env: opts.env ?? process.env,
            stdio: ['pipe', 'pipe', 'pipe'],
            // 自成进程组，超时时能连同命令派生的子进程一起杀掉
            detached: true,
          });

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
      // 不等待 close：孙进程可能仍持有管道，直接按超时收尾
      finish({ ok: false, error: `超时（${timeoutMs}ms）` });
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      if (stdout.length < MAX_STDOUT_CHARS) stdout += chunk;
    });
    child.stderr?.on('data', (chunk: string) => {
      if (stderr.length < MAX_STDERR_CHARS) stderr += chunk;
    });
    // 命令可能不读 stdin：忽略 EPIPE，避免未捕获的 stream error 让 TUI 崩掉
    child.stdin?.on('error', () => {});
    child.on('error', (err) => finish({ ok: false, error: err.message }));
    child.on('close', (code) => {
      if (timedOut) return finish({ ok: false, error: `超时（${timeoutMs}ms）` });
      if (code !== 0) {
        return finish({ ok: false, error: stderr.trim() || `退出码 ${code ?? 'null'}` });
      }
      const text = normalizeCommandOutput(stdout);
      if (!text) return finish({ ok: false, error: '空输出' });
      finish({ ok: true, text });
    });

    try {
      child.stdin?.end(JSON.stringify(payload));
    } catch {
      // 子进程已退出：交给 close/error 事件收尾
    }
  });
}
