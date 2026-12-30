import { Box, render, Static, useApp, useInput } from 'ink';
import { useEffect, useRef, useState } from 'react';
import type { AgentEvent } from '../agent/loop.js';
import type { AgentRuntime } from '../agent/runtime.js';
import { type CommandResult, findSlashCommand, listCommands } from '../commands/registry.js';
import { errorMessage } from '../core/errors.js';
import { textOf, thinkingOf } from '../core/messages.js';
import { VERSION } from '../core/version.js';
import { t } from '../i18n.js';
import type { ApprovalResponse } from '../permissions/engine.js';
import {
  ApprovalPrompt,
  type ApprovalState,
  EMPTY_LIVE,
  InputBox,
  ItemView,
  type LiveState,
  LiveView,
  resultPreview,
  StatusBar,
  type TranscriptItem,
} from './components.js';

export interface AppProps {
  runtime: AgentRuntime;
  initialPrompt?: string;
  warnings?: string[];
}

interface StatsState {
  version: string;
  provider: string;
  model: string;
  mode: string;
  inputTokens: number;
  outputTokens: number;
  contextRatio: number;
  sessionId: string;
}

function readStats(runtime: AgentRuntime): StatsState {
  return {
    version: VERSION,
    provider: runtime.providerName,
    model: runtime.model,
    mode: runtime.permissions.mode,
    inputTokens: runtime.usage.inputTokens,
    outputTokens: runtime.usage.outputTokens,
    contextRatio: runtime.contextEstimate().ratio,
    sessionId: runtime.sessionId,
  };
}

export function App({ runtime, initialPrompt, warnings }: AppProps) {
  const { exit } = useApp();
  const [items, setItems] = useState<TranscriptItem[]>([]);
  const [generation, setGeneration] = useState(0);
  const [live, setLive] = useState<LiveState>(EMPTY_LIVE);
  const [approval, setApproval] = useState<ApprovalState | null>(null);
  const [busy, setBusy] = useState(false);
  const [spinnerFrame, setSpinnerFrame] = useState(0);
  const [stats, setStats] = useState<StatsState>(() => readStats(runtime));

  const idRef = useRef(1);
  const nextId = (): number => idRef.current++;
  const busyRef = useRef(false);
  const liveRef = useRef<LiveState>(EMPTY_LIVE);
  const runningToolRef = useRef<{ name: string; summary: string } | null>(null);
  const approvalResolveRef = useRef<((resp: ApprovalResponse) => void) | null>(null);
  const initialPromptSentRef = useRef(false);
  const bootstrappedRef = useRef(false);
  // 流式增量按 40ms 合并刷新，避免每个 token 都触发一次 React 重绘
  const pendingDeltasRef = useRef<{ text: string; thinking: string }>({ text: '', thinking: '' });
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const pushItem = (item: TranscriptItem): void => {
    setItems((prev) => [...prev, item]);
  };

  const refreshStats = (): void => {
    setStats(readStats(runtime));
  };

  const setLiveState = (updater: (prev: LiveState) => LiveState): void => {
    const next = updater(liveRef.current);
    liveRef.current = next;
    setLive(next);
  };

  const flushLiveDeltas = (): void => {
    if (flushTimerRef.current) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    const { text, thinking } = pendingDeltasRef.current;
    if (!text && !thinking) return;
    pendingDeltasRef.current = { text: '', thinking: '' };
    setLiveState((prev) => ({
      ...prev,
      assistantText: prev.assistantText + text,
      thinking: prev.thinking + thinking,
    }));
  };

  const scheduleLiveFlush = (): void => {
    if (flushTimerRef.current) return;
    flushTimerRef.current = setTimeout(() => {
      flushTimerRef.current = null;
      flushLiveDeltas();
    }, 40);
  };

  const completeInput = (value: string): string | undefined => {
    if (!value.startsWith('/') || /\s/.test(value)) return undefined;
    const names = listCommands(runtime.cwd).map((c) => `/${c.name}`);
    const matches = names.filter((n) => n.startsWith(value));
    if (matches.length === 1) return `${matches[0]} `;
    if (matches.length > 1) {
      let prefix = matches[0]!;
      for (const m of matches.slice(1)) {
        while (prefix.length > 0 && !m.startsWith(prefix)) prefix = prefix.slice(0, -1);
      }
      if (prefix.length > value.length) return prefix;
    }
    return undefined;
  };

  // ---- 审批回调 ----
  useEffect(() => {
    runtime.approver = (req) =>
      new Promise<ApprovalResponse>((resolve) => {
        approvalResolveRef.current = resolve;
        setApproval({ toolName: req.toolName, summary: req.summary, reason: req.reason });
      });
  }, [runtime]);

  const resolveApproval = (resp: ApprovalResponse): void => {
    const resolve = approvalResolveRef.current;
    approvalResolveRef.current = null;
    setApproval(null);
    resolve?.(resp);
  };

  useInput(
    (input, key) => {
      if (!approval) return;
      const ch = input.toLowerCase();
      if (ch === 'y' || key.return) resolveApproval({ approved: true });
      else if (ch === 'a') resolveApproval({ approved: true, always: true });
      else if (ch === 'n' || key.escape) resolveApproval({ approved: false });
    },
    { isActive: approval !== null },
  );

  // ---- spinner ----
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => setSpinnerFrame((f) => (f + 1) % 10), 90);
    return () => clearInterval(timer);
  }, [busy]);

  // ---- 欢迎信息 / 告警（只做一次） ----
  useEffect(() => {
    if (bootstrappedRef.current) return;
    bootstrappedRef.current = true;
    const banner: TranscriptItem[] = [
      {
        id: nextId(),
        kind: 'system',
        level: 'info',
        text: [
          `墨工 Mogong v${VERSION} — ${runtime.providerName}/${runtime.model}`,
          t('tui.workdir', { cwd: runtime.cwd }),
          t('tui.welcomeHint'),
        ].join('\n'),
      },
    ];
    for (const w of warnings ?? []) {
      banner.push({ id: nextId(), kind: 'system', level: 'warn', text: w });
    }
    setItems((prev) => [...banner, ...prev]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- 清屏（/clear、/resume）----
  const clearTranscript = (): void => {
    process.stdout.write('\x1b[2J\x1b[3J\x1b[H');
    setGeneration((g) => g + 1);
    setItems([]);
  };

  // ---- 运行一次 Agent 回合 ----
  const runAgentTurn = async (text: string): Promise<void> => {
    busyRef.current = true;
    setBusy(true);
    pushItem({ id: nextId(), kind: 'user', text });
    liveRef.current = EMPTY_LIVE;
    setLive(EMPTY_LIVE);
    runningToolRef.current = null;

    const handleEvent = (ev: AgentEvent): void => {
      switch (ev.type) {
        case 'text_delta':
          pendingDeltasRef.current.text += ev.text;
          scheduleLiveFlush();
          break;
        case 'thinking_delta':
          pendingDeltasRef.current.thinking += ev.text;
          scheduleLiveFlush();
          break;
        case 'message': {
          const textContent = textOf(ev.message);
          const think = thinkingOf(ev.message);
          // message 事件里的内容才是完整的：丢弃尚未刷新的增量缓冲
          if (flushTimerRef.current) {
            clearTimeout(flushTimerRef.current);
            flushTimerRef.current = null;
          }
          pendingDeltasRef.current = { text: '', thinking: '' };
          liveRef.current = { ...liveRef.current, assistantText: '', thinking: '' };
          setLive(liveRef.current);
          if (textContent.trim() || think.trim()) {
            pushItem({
              id: nextId(),
              kind: 'assistant',
              text: textContent,
              thinking: think.trim() ? think : undefined,
            });
          }
          refreshStats();
          break;
        }
        case 'tool_start':
          runningToolRef.current = { name: ev.name, summary: ev.summary };
          setLiveState((prev) => ({ ...prev, tool: { name: ev.name, summary: ev.summary } }));
          break;
        case 'tool_end': {
          const running = runningToolRef.current;
          runningToolRef.current = null;
          setLiveState((prev) => ({ ...prev, tool: null }));
          pushItem({
            id: nextId(),
            kind: 'tool',
            name: ev.name,
            summary: running?.summary ?? ev.name,
            status: ev.denied ? 'denied' : ev.result.isError ? 'error' : 'done',
            preview: resultPreview(ev.result.content),
            durationMs: ev.durationMs,
          });
          break;
        }
        case 'todos':
          pushItem({ id: nextId(), kind: 'todos', todos: ev.todos });
          break;
        case 'compact':
          pushItem({
            id: nextId(),
            kind: 'system',
            level: 'info',
            text: t('tui.compacted', { dropped: ev.dropped, len: ev.summary.length }),
          });
          break;
        case 'notice':
          pushItem({ id: nextId(), kind: 'system', level: ev.level, text: ev.text });
          break;
        case 'permission_request':
        case 'turn_start':
        case 'done':
          break;
      }
    };

    try {
      for await (const ev of runtime.send(text)) {
        handleEvent(ev);
      }
    } catch (err) {
      pushItem({ id: nextId(), kind: 'system', level: 'error', text: errorMessage(err) });
    } finally {
      if (flushTimerRef.current) {
        clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
      pendingDeltasRef.current = { text: '', thinking: '' };
      busyRef.current = false;
      setBusy(false);
      liveRef.current = EMPTY_LIVE;
      setLive(EMPTY_LIVE);
      runningToolRef.current = null;
      if (approvalResolveRef.current) {
        const resolve = approvalResolveRef.current;
        approvalResolveRef.current = null;
        setApproval(null);
        resolve({ approved: false, reason: t('tui.runEnded') });
      }
      refreshStats();
    }
  };

  // ---- 处理输入（slash 命令或普通消息） ----
  const processInput = async (raw: string): Promise<void> => {
    if (busyRef.current) return;
    const text = raw.trim();
    if (!text) return;

    const slash = findSlashCommand(text, runtime.cwd);
    if (slash) {
      let result: CommandResult | undefined;
      busyRef.current = true;
      setBusy(true);
      try {
        result = await slash.command.handler({
          runtime,
          cwd: runtime.cwd,
          settings: runtime.settings,
          raw: text,
          args: slash.args,
        });
      } catch (err) {
        result = { output: t('tui.commandError', { error: errorMessage(err) }) };
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
      refreshStats();
      if (result?.action === 'clear') clearTranscript();
      if (result?.output) {
        pushItem({ id: nextId(), kind: 'system', level: 'info', text: result.output });
      }
      if (result?.action === 'exit') {
        exit();
        return;
      }
      if (result?.prompt) {
        await runAgentTurn(result.prompt);
      }
      return;
    }

    await runAgentTurn(text);
  };

  // ---- 初始提示 ----
  useEffect(() => {
    if (initialPrompt && !initialPromptSentRef.current) {
      initialPromptSentRef.current = true;
      void processInput(initialPrompt);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Box flexDirection="column">
      <Static key={generation} items={items}>
        {(item) => <ItemView key={item.id} item={item} />}
      </Static>
      <LiveView live={live} spinnerFrame={spinnerFrame} />
      {approval ? (
        <ApprovalPrompt state={approval} />
      ) : (
        <Box marginTop={1}>
          <InputBox
            active={!busy}
            busy={busy}
            onSubmit={(text) => {
              void processInput(text);
            }}
            onAbort={() => runtime.abort()}
            onExit={() => exit()}
            complete={completeInput}
            placeholder={busy ? t('tui.placeholderBusy') : t('tui.placeholder')}
          />
        </Box>
      )}
      <StatusBar
        version={stats.version}
        provider={stats.provider}
        model={stats.model}
        mode={stats.mode}
        inputTokens={stats.inputTokens}
        outputTokens={stats.outputTokens}
        contextRatio={stats.contextRatio}
        sessionId={stats.sessionId}
        busy={busy}
        spinnerFrame={spinnerFrame}
      />
    </Box>
  );
}

export interface RunTuiOptions {
  runtime: AgentRuntime;
  initialPrompt?: string;
  warnings?: string[];
}

/** 启动交互式 TUI，直到用户退出 */
export async function runTui(opts: RunTuiOptions): Promise<void> {
  const instance = render(<App runtime={opts.runtime} initialPrompt={opts.initialPrompt} warnings={opts.warnings} />, {
    exitOnCtrlC: false,
  });
  await instance.waitUntilExit();
}
