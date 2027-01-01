import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { z } from 'zod';
import type { BackgroundTaskHandle, ForegroundBash } from '../../tasks/background.js';
import { defineTool, errResult, type ToolResult } from '../types.js';

const DEFAULT_TIMEOUT_MS = 120000;
const MAX_OUTPUT_CHARS = 30000;

const schema = z.object({
  command: z.string().min(1).describe('要执行的 shell 命令（通过 bash -c 在项目工作目录运行）'),
  timeout: z.number().int().min(1000).max(600000).optional().describe('超时毫秒数，默认 120000，最大 600000'),
  description: z.string().optional().describe('这条命令做什么的简短描述（用于界面展示）'),
  run_in_background: z
    .boolean()
    .optional()
    .describe('在后台运行命令：立即返回任务 ID，完成时会收到通知（适合耗时很长的命令）'),
});

/** 输出缓冲：保留首尾各一半，中间省略 */
class CappedBuffer {
  private readonly half: number;
  private head = '';
  private tail = '';
  private total = 0;

  constructor(private readonly max: number) {
    this.half = Math.floor(max / 2);
  }

  append(chunk: string): void {
    this.total += chunk.length;
    let rest = chunk;
    if (this.head.length < this.half) {
      const need = this.half - this.head.length;
      this.head += rest.slice(0, need);
      rest = rest.slice(need);
    }
    if (rest.length > 0) {
      this.tail += rest;
      if (this.tail.length > this.half) {
        this.tail = this.tail.slice(this.tail.length - this.half);
      }
    }
  }

  render(): string {
    if (this.total <= this.max) return this.head + this.tail;
    const omitted = this.total - this.head.length - this.tail.length;
    return `${this.head}\n… [输出过长，已省略中间 ${omitted} 字符] …\n${this.tail}`;
  }
}

export const BashTool = defineTool({
  name: 'Bash',
  description:
    '在项目工作目录执行 bash 命令，返回退出码、stdout 与 stderr（输出超长会截断）。适合运行测试、构建、git 查询等；读文件用 Read、搜内容用 Grep/Glob、改文件用 Edit/Write。命令可能被权限系统要求用户批准；超时或中断会终止整个进程组。',
  schema,
  readOnly: false,
  async execute({ command, timeout, description, run_in_background }, ctx): Promise<ToolResult> {
    const timeoutMs = timeout ?? DEFAULT_TIMEOUT_MS;
    const manager = ctx.background;
    const backgroundRequested = Boolean(run_in_background && manager);
    if (ctx.signal?.aborted && !backgroundRequested) return errResult('命令已中断（aborted）。');
    const desc = description?.trim() || command.replace(/\s+/g, ' ').trim().slice(0, 80) || command;

    return new Promise<ToolResult>((resolvePromise) => {
      let child: ChildProcess;
      const isWin = process.platform === 'win32';
      try {
        child = isWin
          ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${command}"`], {
              cwd: ctx.cwd,
              env: {
                ...process.env,
                ...(ctx.settings.env ?? {}),
                MOGONG_SESSION_ID: ctx.sessionId,
              },
              stdio: ['ignore', 'pipe', 'pipe'],
              windowsHide: true,
              // 参数原样交给 cmd.exe：/s 会剥掉最外层引号，内部的 " 因此能保留
              windowsVerbatimArguments: true,
            })
          : spawn('/bin/bash', ['-c', command], {
              cwd: ctx.cwd,
              env: {
                ...process.env,
                ...(ctx.settings.env ?? {}),
                MOGONG_SESSION_ID: ctx.sessionId,
              },
              stdio: ['ignore', 'pipe', 'pipe'],
              detached: true,
            });
      } catch (err) {
        resolvePromise(errResult(`无法启动命令：${err instanceof Error ? err.message : String(err)}`));
        return;
      }

      const stdout = new CappedBuffer(MAX_OUTPUT_CHARS);
      const stderr = new CappedBuffer(MAX_OUTPUT_CHARS);
      let settled = false;
      let timedOut = false;
      let aborted = false;
      let spawnError: Error | null = null;
      let backgroundMode = backgroundRequested;
      let bgHandle: BackgroundTaskHandle | null = null;
      let timer: ReturnType<typeof setTimeout> | null = null;

      const combinedOutput = (): string => {
        const out = stdout.render();
        const err = stderr.render();
        if (out && err) return `${out}\n${err}`;
        return out || err;
      };
      const backgroundResult = (id: string): ToolResult => ({
        content: `Command running in the background with ID: ${id}. You will be notified when it completes.`,
        display: 'Running in the background',
      });

      const killGroup = (): void => {
        if (child.pid) {
          if (isWin) {
            try {
              spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
            } catch {
              /* ignore */
            }
          } else {
            try {
              process.kill(-child.pid, 'SIGKILL');
            } catch {
              /* 进程组可能已退出 */
            }
          }
        }
        try {
          child.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      };

      // Ctrl+B：把当前前台命令转入后台，立即返回工具结果，子进程继续运行并在结束时收到通知
      const moveToBackground = (): void => {
        if (backgroundMode || settled || !manager) return;
        backgroundMode = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        ctx.signal?.removeEventListener('abort', onAbort);
        manager.clearForeground(fgEntry);
        bgHandle = manager.register({ description: desc, command });
        settled = true;
        resolvePromise(backgroundResult(bgHandle.id));
      };
      const fgEntry: ForegroundBash = { description: desc, command, detach: moveToBackground };

      const onAbort = (): void => {
        aborted = true;
        killGroup();
      };

      function finalize(code: number | null, signal: NodeJS.Signals | null): void {
        if (backgroundMode) {
          bgHandle?.finish(code, combinedOutput());
          return;
        }
        if (settled) return;
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        ctx.signal?.removeEventListener('abort', onAbort);
        manager?.clearForeground(fgEntry);

        if (spawnError) {
          resolvePromise(errResult(`命令启动失败：${spawnError.message}`));
          return;
        }
        const out = stdout.render();
        const err = stderr.render();
        const parts: string[] = [];
        if (timedOut) parts.push(`命令超时（${timeoutMs} ms），已被终止。`);
        if (aborted) parts.push('命令被用户中断。');
        parts.push(`Exit code: ${code === null ? `(signal ${signal ?? 'unknown'})` : code}`);
        if (out) parts.push(`stdout:\n${out}`);
        if (err) parts.push(`stderr:\n${err}`);
        if (!out && !err) parts.push('(无输出)');
        resolvePromise({
          content: parts.join('\n'),
          isError: timedOut || aborted || code !== 0,
        });
      }

      child.stdout?.on('data', (d: Buffer) => stdout.append(d.toString('utf8')));
      child.stderr?.on('data', (d: Buffer) => stderr.append(d.toString('utf8')));
      child.on('error', (err) => {
        spawnError = err;
        finalize(-1, null);
      });
      child.on('close', (code, signal) => finalize(code, signal));

      if (backgroundMode && manager) {
        // 直接在后台启动：立即返回任务 ID
        bgHandle = manager.register({ description: desc, command });
        settled = true;
        resolvePromise(backgroundResult(bgHandle.id));
        return;
      }

      if (manager) manager.setForeground(fgEntry);
      timer = setTimeout(() => {
        timedOut = true;
        killGroup();
      }, timeoutMs);
      ctx.signal?.addEventListener('abort', onAbort, { once: true });
    });
  },
  formatSummary: ({ command, description }) => {
    const oneLine = command.replace(/\s+/g, ' ').trim();
    const shown = oneLine.length > 160 ? `${oneLine.slice(0, 157)}…` : oneLine;
    return description ? `${description} — ${shown}` : shown;
  },
  getResource: ({ command }) => command,
});
