import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { z } from 'zod';
import { defineTool, errResult, type ToolResult } from './types.js';

const DEFAULT_TIMEOUT_MS = 120000;
const MAX_OUTPUT_CHARS = 30000;

const schema = z.object({
  command: z.string().min(1).describe('要执行的 shell 命令（通过 bash -c 在项目工作目录运行）'),
  timeout: z.number().int().min(1000).max(600000).optional().describe('超时毫秒数，默认 120000，最大 600000'),
  description: z.string().optional().describe('这条命令做什么的简短描述（用于界面展示）'),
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
  async execute({ command, timeout }, ctx): Promise<ToolResult> {
    const timeoutMs = timeout ?? DEFAULT_TIMEOUT_MS;
    if (ctx.signal?.aborted) return errResult('命令已中断（aborted）。');

    return new Promise<ToolResult>((resolvePromise) => {
      let child: ChildProcess;
      const isWin = process.platform === 'win32';
      try {
        child = isWin
          ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', command], {
              cwd: ctx.cwd,
              env: {
                ...process.env,
                ...(ctx.settings.env ?? {}),
                MOGONG_SESSION_ID: ctx.sessionId,
              },
              stdio: ['ignore', 'pipe', 'pipe'],
              windowsHide: true,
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

      const timer = setTimeout(() => {
        timedOut = true;
        killGroup();
      }, timeoutMs);

      const onAbort = (): void => {
        aborted = true;
        killGroup();
      };
      ctx.signal?.addEventListener('abort', onAbort, { once: true });

      function finalize(code: number | null, signal: NodeJS.Signals | null): void {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ctx.signal?.removeEventListener('abort', onAbort);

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
    });
  },
  formatSummary: ({ command, description }) => {
    const oneLine = command.replace(/\s+/g, ' ').trim();
    const shown = oneLine.length > 160 ? `${oneLine.slice(0, 157)}…` : oneLine;
    return description ? `${description} — ${shown}` : shown;
  },
  getResource: ({ command }) => command,
});
