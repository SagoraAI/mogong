import { estimateCost } from '../agent/cost.js';
import type { AgentRuntime } from '../agent/runtime.js';
import { textOf } from '../core/messages.js';
import { t } from '../i18n.js';

export interface PrintOptions {
  outputFormat: 'text' | 'json' | 'stream-json';
}

export interface PrintResult {
  exitCode: number;
  result: string;
}

export interface PrintStreams {
  stdout?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
}

/**
 * 无头模式：正文流式写 stdout，工具/压缩/notice 日志写 stderr。
 * json 模式下 stdout 只在结束时输出单个 JSON 对象。
 */
export async function runPrintOnce(
  runtime: AgentRuntime,
  prompt: string,
  opts: PrintOptions,
  streams: PrintStreams = {},
): Promise<PrintResult> {
  const stdout = streams.stdout ?? process.stdout;
  const stderr = streams.stderr ?? process.stderr;
  const json = opts.outputFormat === 'json';
  const streamJson = opts.outputFormat === 'stream-json';
  const log = (s: string): void => {
    stderr.write(`${s}\n`);
  };

  let finalText = '';
  let isError = false;
  let turns = 0;
  let wroteDelta = false;
  let lastChar = '\n';

  for await (const ev of runtime.send(prompt)) {
    if (streamJson) stdout.write(`${JSON.stringify(ev)}\n`);
    switch (ev.type) {
      case 'text_delta':
        if (!json && !streamJson) {
          stdout.write(ev.text);
          wroteDelta = true;
          lastChar = ev.text.slice(-1) || lastChar;
        }
        break;
      case 'thinking_delta':
        break;
      case 'message': {
        const t = textOf(ev.message);
        if (t.trim()) finalText = t;
        break;
      }
      case 'tool_start':
        log(`[tool] ${ev.name}: ${ev.summary}`);
        break;
      case 'tool_end':
        log(
          `[tool] ${ev.name}: ${ev.result.isError ? 'error' : 'done'}${ev.denied ? ' (denied)' : ''} (${ev.durationMs}ms)`,
        );
        break;
      case 'permission_request':
        log(`[permission] ${ev.name}: ${ev.summary} — ${ev.reason ?? ''}`);
        break;
      case 'compact':
        log(t('print.compact', { dropped: ev.dropped }));
        break;
      case 'notice':
        if (ev.level === 'error') isError = true;
        log(`[${ev.level}] ${ev.text}`);
        break;
      case 'done':
        turns = ev.turns;
        if (ev.reason === 'error' || ev.reason === 'max_turns' || ev.reason === 'aborted') isError = true;
        break;
      case 'todos':
      case 'turn_start':
        break;
    }
  }

  if (json) {
    const usage = runtime.usage;
    const cost = estimateCost(runtime.model, usage);
    const payload: Record<string, unknown> = {
      result: finalText,
      session_id: runtime.sessionId,
      provider: runtime.providerName,
      model: runtime.model,
      usage,
      ...(cost !== undefined ? { cost_usd: Number(cost.toFixed(6)) } : {}),
      num_turns: turns,
      is_error: isError,
    };
    stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else if (wroteDelta && lastChar !== '\n') {
    stdout.write('\n');
  }

  return { exitCode: isError ? 1 : 0, result: finalText };
}
