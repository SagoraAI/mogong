import { z } from 'zod';
import { errorMessage } from '../core/errors.js';
import { defineTool, errResult, type Tool, type ToolResult } from '../tools/types.js';

const DEFAULT_TERMINAL_TIMEOUT_MS = 120000;
const KILL_GRACE_MS = 1500;
const MAX_OUTPUT_CHARS = 30000;
const OUTPUT_BYTE_LIMIT = 200000;

export interface TerminalExitStatus {
  exitCode?: number | null;
  signal?: string | null;
}

export interface TerminalOutput {
  output?: string;
  truncated?: boolean;
  exitStatus?: TerminalExitStatus;
}

/**
 * 客户端终端桥：把 ACP 的 terminal/* 客户端方法抽象出来，
 * 让 Bash 工具在客户端（编辑器）里执行而不是在服务端本地执行。
 */
export interface ClientTerminalBridge {
  /** terminal/create */
  create(params: {
    sessionId: string;
    command: string;
    args?: string[];
    cwd?: string;
    env?: Record<string, string>;
    outputByteLimit?: number;
  }): Promise<{ terminalId?: string }>;
  /** terminal/wait_for_exit */
  waitForExit(sessionId: string, terminalId: string): Promise<TerminalExitStatus>;
  /** terminal/output */
  output(sessionId: string, terminalId: string): Promise<TerminalOutput>;
  /** terminal/kill */
  kill(sessionId: string, terminalId: string): Promise<void>;
  /** terminal/release */
  release(sessionId: string, terminalId: string): Promise<void>;
}

type WaitOutcome =
  | { kind: 'done'; status: TerminalExitStatus }
  | { kind: 'failed'; error: string }
  | { kind: 'timeout' }
  | { kind: 'abort' };

function shellInvocation(command: string): { command: string; args: string[] } {
  if (process.platform === 'win32') {
    return { command: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', command] };
  }
  return { command: '/bin/bash', args: ['-c', command] };
}

function truncateOutput(text: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  const half = Math.floor(MAX_OUTPUT_CHARS / 2);
  const omitted = text.length - half * 2;
  return `${text.slice(0, half)}\n… [输出过长，已省略中间 ${omitted} 字符] …\n${text.slice(text.length - half)}`;
}

/** 等待客户端终端退出，同时响应超时与中断（中断/超时后由调用方 kill） */
async function awaitExit(
  bridge: ClientTerminalBridge,
  sessionId: string,
  terminalId: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<WaitOutcome> {
  const exit = bridge.waitForExit(sessionId, terminalId).then(
    (status): WaitOutcome => ({ kind: 'done', status }),
    (err): WaitOutcome => ({ kind: 'failed', error: errorMessage(err) }),
  );
  const racers: Promise<WaitOutcome>[] = [exit];
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  if (timeoutMs > 0) {
    racers.push(
      new Promise<WaitOutcome>((resolve) => {
        timer = setTimeout(() => resolve({ kind: 'timeout' }), timeoutMs);
      }),
    );
  }
  if (signal) {
    if (signal.aborted) racers.push(Promise.resolve({ kind: 'abort' }));
    else {
      racers.push(
        new Promise<WaitOutcome>((resolve) => {
          onAbort = () => resolve({ kind: 'abort' });
          signal.addEventListener('abort', onAbort, { once: true });
        }),
      );
    }
  }
  try {
    return await Promise.race(racers);
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
}

/**
 * 生成走客户端终端的 Bash 工具：名字与输入 schema 保持与本地 Bash 一致（模型无需感知），
 * 只是执行体改为 ACP `terminal/create` + `terminal/wait_for_exit` + `terminal/output`，
 * 结束时 `terminal/release`；超时/中断先 `terminal/kill`。不支持 `run_in_background`。
 */
export function createClientTerminalBashTool(bridge: ClientTerminalBridge, sessionId: string): Tool {
  const schema = z.object({
    command: z.string().min(1).describe('要执行的 shell 命令（在客户端终端里通过 bash -c 运行）'),
    timeout: z.number().int().min(1000).max(600000).optional().describe('超时毫秒数，默认 120000，最大 600000'),
    description: z.string().optional().describe('这条命令做什么的简短描述（用于界面展示）'),
  });

  return defineTool({
    name: 'Bash',
    description:
      '在客户端终端（编辑器提供的终端）里执行命令，返回退出码与输出。适合运行测试、构建、git 查询等；读文件用 Read、搜内容用 Grep/Glob、改文件用 Edit/Write。命令可能被权限系统要求用户批准；超时或中断会终止命令。不支持 run_in_background。',
    schema,
    readOnly: false,
    async execute({ command, timeout }, ctx): Promise<ToolResult> {
      const timeoutMs = timeout ?? DEFAULT_TERMINAL_TIMEOUT_MS;
      if (ctx.signal?.aborted) return errResult('命令已中断（aborted）。');

      const invocation = shellInvocation(command);
      let terminalId: string;
      try {
        const created = await bridge.create({
          sessionId,
          command: invocation.command,
          args: invocation.args,
          cwd: ctx.cwd,
          env: { ...(ctx.settings.env ?? {}), MOGONG_SESSION_ID: ctx.sessionId },
          outputByteLimit: OUTPUT_BYTE_LIMIT,
        });
        if (!created?.terminalId) return errResult('客户端终端未返回 terminalId。');
        terminalId = created.terminalId;
      } catch (err) {
        return errResult(`无法在客户端终端启动命令：${errorMessage(err)}`);
      }

      let timedOut = false;
      let aborted = false;
      let exitCode: number | null = null;
      let signalName: string | null = null;
      let outputText = '';
      let truncated = false;

      try {
        const outcome = await awaitExit(bridge, sessionId, terminalId, timeoutMs, ctx.signal);
        if (outcome.kind === 'timeout' || outcome.kind === 'abort') {
          timedOut = outcome.kind === 'timeout';
          aborted = outcome.kind === 'abort';
          await bridge.kill(sessionId, terminalId).catch(() => {});
          const after = await awaitExit(bridge, sessionId, terminalId, KILL_GRACE_MS);
          if (after.kind === 'done') {
            exitCode = after.status.exitCode ?? null;
            signalName = after.status.signal ?? null;
          }
        } else if (outcome.kind === 'done') {
          exitCode = outcome.status.exitCode ?? null;
          signalName = outcome.status.signal ?? null;
        }

        const out = await bridge.output(sessionId, terminalId).catch(() => null);
        if (out) {
          outputText = out.output ?? '';
          truncated = Boolean(out.truncated);
          if (out.exitStatus && exitCode === null && signalName === null && !timedOut && !aborted) {
            exitCode = out.exitStatus.exitCode ?? null;
            signalName = out.exitStatus.signal ?? null;
          }
        }
      } finally {
        void bridge.release(sessionId, terminalId).catch(() => {});
      }

      const parts: string[] = [];
      if (timedOut) parts.push(`命令超时（${timeoutMs} ms），已被终止。`);
      if (aborted) parts.push('命令被用户中断。');
      parts.push(`Exit code: ${exitCode === null ? `(signal ${signalName ?? 'unknown'})` : exitCode}`);
      const out = truncateOutput(outputText);
      if (out) parts.push(`output:\n${out}`);
      if (truncated) parts.push('（客户端终端输出已被截断）');
      if (!out) parts.push('(无输出)');
      return {
        content: parts.join('\n'),
        isError: timedOut || aborted || exitCode === null || exitCode !== 0,
      };
    },
    formatSummary: ({ command, description }) => {
      const oneLine = command.replace(/\s+/g, ' ').trim();
      const shown = oneLine.length > 160 ? `${oneLine.slice(0, 157)}…` : oneLine;
      return description ? `${description} — ${shown}` : shown;
    },
    getResource: ({ command }) => command,
  });
}
