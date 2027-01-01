import { type ChildProcess, spawn } from 'node:child_process';
import type { HookEventName, HooksConfig } from '../config/settings.js';

export interface HookResult {
  blocked: boolean;
  reason?: string;
  additionalContext: string[];
  notices: string[];
}

interface HookCommandResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  spawnError?: string;
}

const MAX_STREAM_CHARS = 64 * 1024;

function runHookCommand(
  command: string,
  stdinText: string,
  opts: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number; signal?: AbortSignal },
): Promise<HookCommandResult> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child =
        process.platform === 'win32'
          ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${command}"`], {
              cwd: opts.cwd,
              env: opts.env,
              stdio: ['pipe', 'pipe', 'pipe'],
              windowsHide: true,
              // 参数原样交给 cmd.exe：/s 会剥掉最外层引号，内部的 " 因此能保留
              windowsVerbatimArguments: true,
            })
          : spawn('sh', ['-c', command], {
              cwd: opts.cwd,
              env: opts.env,
              stdio: ['pipe', 'pipe', 'pipe'],
            });
    } catch (err) {
      resolve({
        code: null,
        signal: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        aborted: false,
        spawnError: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let aborted = false;

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
    }, opts.timeoutMs);

    const onAbort = (): void => {
      aborted = true;
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    const finish = (code: number | null, signal: NodeJS.Signals | null, spawnError?: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({ code, signal, stdout, stderr, timedOut, aborted, spawnError });
    };

    child.stdout?.on('data', (d: Buffer) => {
      if (stdout.length < MAX_STREAM_CHARS) stdout += d.toString('utf8').slice(0, MAX_STREAM_CHARS - stdout.length);
    });
    child.stderr?.on('data', (d: Buffer) => {
      if (stderr.length < MAX_STREAM_CHARS) stderr += d.toString('utf8').slice(0, MAX_STREAM_CHARS - stderr.length);
    });
    child.on('error', (err) => finish(null, null, err.message));
    child.on('close', (code, signal) => finish(code, signal));

    // 写 stdin 并关闭；忽略 EPIPE（hook 可能不读 stdin 就退出）
    child.stdin?.on('error', () => {
      /* ignore */
    });
    try {
      child.stdin?.end(stdinText);
    } catch {
      /* ignore */
    }
  });
}

export function matcherMatches(matcher: string | undefined, value: string): boolean {
  if (!matcher || matcher.trim() === '' || matcher.trim() === '*') return true;
  try {
    return new RegExp(`^(?:${matcher})$`).test(value);
  } catch {
    return matcher === value;
  }
}

function tryParseJson(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Hooks 运行器：按事件 + matcher 执行外部命令。
 * 命令从 stdin 读取 JSON 载荷；退出码 0 放行（stdout JSON 可给出 decision/additionalContext），
 * 退出码 2 阻断（stderr 作为原因），其他退出码/超时/启动失败仅告警不阻断。
 */
export class HookRunner {
  private readonly config: HooksConfig;
  private readonly cwd: string;
  private readonly env: NodeJS.ProcessEnv;

  constructor(config: HooksConfig, cwd: string, env?: NodeJS.ProcessEnv) {
    this.config = config ?? {};
    this.cwd = cwd;
    this.env = env ?? process.env;
  }

  has(event: HookEventName): boolean {
    return (this.config[event]?.length ?? 0) > 0;
  }

  async run(event: HookEventName, payload: Record<string, unknown>, signal?: AbortSignal): Promise<HookResult> {
    const result: HookResult = { blocked: false, additionalContext: [], notices: [] };
    const matchers = this.config[event] ?? [];
    if (matchers.length === 0) return result;

    const toolName = typeof payload.tool_name === 'string' ? payload.tool_name : undefined;
    const input = JSON.stringify({ hook_event_name: event, cwd: this.cwd, ...payload });

    for (const m of matchers) {
      if ((event === 'PreToolUse' || event === 'PostToolUse') && toolName !== undefined) {
        if (!matcherMatches(m.matcher, toolName)) continue;
      }
      for (const hook of m.hooks ?? []) {
        if (!hook || typeof hook.command !== 'string' || hook.command.trim() === '') continue;
        if (signal?.aborted) return result;
        const timeoutSec = hook.timeout ?? 60;
        const res = await runHookCommand(hook.command, input, {
          cwd: this.cwd,
          env: this.env,
          timeoutMs: Math.max(1, timeoutSec) * 1000,
          signal,
        });
        if (res.spawnError) {
          result.notices.push(`Hook 执行失败（${event}：${hook.command}）：${res.spawnError}`);
          continue;
        }
        if (res.aborted) return result;
        if (res.timedOut) {
          result.notices.push(`Hook 超时（${event}，${timeoutSec}s）：${hook.command}`);
          continue;
        }
        if (res.code === 2) {
          result.blocked = true;
          result.reason = res.stderr.trim() || `Hook 阻断了该操作（${event}）`;
          return result;
        }
        if (res.code !== 0) {
          const detail = res.stderr.trim().slice(0, 200);
          result.notices.push(
            `Hook 返回非零退出码 ${res.code ?? 'null'}（${event}：${hook.command}）${detail ? ` — ${detail}` : ''}`,
          );
          continue;
        }
        const parsed = tryParseJson(res.stdout.trim());
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const obj = parsed as Record<string, unknown>;
          const specific =
            obj.hookSpecificOutput && typeof obj.hookSpecificOutput === 'object'
              ? (obj.hookSpecificOutput as Record<string, unknown>)
              : undefined;
          const additional = specific?.additionalContext ?? obj.additionalContext;
          if (typeof additional === 'string' && additional.trim() !== '') {
            result.additionalContext.push(additional);
          }
          if (obj.decision === 'block' || specific?.decision === 'block') {
            result.blocked = true;
            result.reason =
              typeof obj.reason === 'string' && obj.reason.trim() ? obj.reason : `Hook 阻断了该操作（${event}）`;
            return result;
          }
        }
      }
    }
    return result;
  }
}
