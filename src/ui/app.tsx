import { Box, render, Static, useApp, useInput, useStdout } from 'ink';
import { useEffect, useRef, useState } from 'react';
import type { AgentEvent } from '../agent/loop.js';
import type { AgentRuntime } from '../agent/runtime.js';
import { type CommandResult, findSlashCommand, listCommands } from '../commands/registry.js';
import { DEFAULT_MODEL_ALIAS, resolveModelConfig } from '../config/settings.js';
import { errorMessage } from '../core/errors.js';
import { textOf, thinkingOf } from '../core/messages.js';
import { formatModelLabel } from '../core/model-label.js';
import { VERSION } from '../core/version.js';
import { t } from '../i18n.js';
import type { ApprovalResponse } from '../permissions/engine.js';
import {
  ApprovalPrompt,
  type ApprovalState,
  approvalRows,
  EMPTY_LIVE,
  InputBox,
  ItemView,
  itemRows,
  type LiveState,
  LiveView,
  liveRows,
  type ModelOption,
  ModelPicker,
  type ModelPickerState,
  pickerRows,
  resultPreview,
  type SlashCommandHint,
  StatusBar,
  statusRows,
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
    model: formatModelLabel(runtime.model, runtime.contextWindow, runtime.modelAlias),
    mode: runtime.permissions.mode,
    inputTokens: runtime.usage.inputTokens,
    outputTokens: runtime.usage.outputTokens,
    contextRatio: runtime.contextEstimate().ratio,
    sessionId: runtime.sessionId,
  };
}

/** banner 第二行的计费/来源标签（对应 Claude Code 的 "API Usage Billing"） */
function billingLabel(runtime: AgentRuntime): string {
  const type = runtime.profile.type;
  if (type === 'mock') return 'Mock';
  if (type === 'ollama' || type === 'ollama-native') return 'Local';
  const baseUrl = runtime.profile.baseUrl ?? '';
  if (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(baseUrl)) return 'Local';
  return 'API Usage Billing';
}

export function App({ runtime, initialPrompt, warnings }: AppProps) {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const idRef = useRef(1);
  const nextId = (): number => idRef.current++;
  const [items, setItems] = useState<TranscriptItem[]>(() => {
    const banner: TranscriptItem[] = [
      {
        id: nextId(),
        kind: 'banner',
        version: VERSION,
        provider: runtime.providerName,
        model: formatModelLabel(runtime.model, runtime.contextWindow, runtime.modelAlias),
        cwd: runtime.cwd,
        billing: billingLabel(runtime),
      },
    ];
    for (const w of warnings ?? []) {
      banner.push({ id: nextId(), kind: 'system', level: 'warn', text: w });
    }
    return banner;
  });
  const [generation, setGeneration] = useState(0);
  const [live, setLive] = useState<LiveState>(EMPTY_LIVE);
  const [approval, setApproval] = useState<ApprovalState | null>(null);
  const [picker, setPicker] = useState<ModelPickerState | null>(null);
  const [busy, setBusy] = useState(false);
  const [spinnerFrame, setSpinnerFrame] = useState(0);
  const [stats, setStats] = useState<StatsState>(() => readStats(runtime));
  const [termSize, setTermSize] = useState(() => ({
    columns: stdout.columns ?? 80,
    rows: stdout.rows ?? 24,
  }));
  // 输入框初始高度：1 行输入 + 上下两条边框线
  const [inputRowCount, setInputRowCount] = useState(3);
  const [commands] = useState<SlashCommandHint[]>(() =>
    listCommands(runtime.cwd).map((c) => ({ name: c.name, description: c.description, usage: c.usage })),
  );

  const busyRef = useRef(false);
  const liveRef = useRef<LiveState>(EMPTY_LIVE);
  const runningToolRef = useRef<{ name: string; summary: string } | null>(null);
  const approvalResolveRef = useRef<((resp: ApprovalResponse) => void) | null>(null);
  const initialPromptSentRef = useRef(false);
  const itemRowCacheRef = useRef<{ columns: number; rows: Map<number, number> }>({
    columns: 0,
    rows: new Map(),
  });
  // 流式增量按 40ms 合并刷新，避免每个 token 都触发一次 React 重绘
  const pendingDeltasRef = useRef<{ text: string; thinking: string }>({ text: '', thinking: '' });
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ---- 终端尺寸（窗口缩放时重算底部分隔高度）----
  useEffect(() => {
    const onResize = (): void => {
      setTermSize({ columns: stdout.columns ?? 80, rows: stdout.rows ?? 24 });
    };
    stdout.on('resize', onResize);
    return () => {
      stdout.off('resize', onResize);
    };
  }, [stdout]);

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

  // ---- 模型选择器（/model）----
  const openModelPicker = (): void => {
    const models = runtime.profile.models?.length ? [...runtime.profile.models] : [];
    if (!models.includes(runtime.model)) models.unshift(runtime.model);
    // 首项提供 default 别名（解析为 provider 的默认模型），无默认模型（如 openai 未配置）时省略
    let defaultModel: string | undefined;
    try {
      defaultModel = resolveModelConfig(
        runtime.settings,
        { provider: runtime.providerName, model: DEFAULT_MODEL_ALIAS },
        process.env,
      ).model;
    } catch {
      defaultModel = undefined;
    }
    const options: ModelOption[] = [];
    const defaultIsCurrent = runtime.modelAlias === DEFAULT_MODEL_ALIAS;
    if (defaultModel) {
      options.push({
        provider: runtime.providerName,
        model: DEFAULT_MODEL_ALIAS,
        displayModel: formatModelLabel(defaultModel, runtime.contextWindow, DEFAULT_MODEL_ALIAS),
        current: defaultIsCurrent,
      });
    }
    for (const model of models) {
      options.push({
        provider: runtime.providerName,
        model,
        displayModel: formatModelLabel(model, runtime.contextWindow),
        current: !defaultIsCurrent && model === runtime.model,
      });
    }
    const index = Math.max(
      0,
      options.findIndex((o) => o.current),
    );
    setPicker({ options, index });
  };

  const chooseModel = (opt: ModelOption): void => {
    setPicker(null);
    try {
      const resolved = runtime.switchModel(opt.provider, opt.model);
      refreshStats();
      pushItem({
        id: nextId(),
        kind: 'system',
        level: 'info',
        text: t('tui.modelSwitched', {
          provider: resolved.providerName,
          model: formatModelLabel(resolved.model, resolved.contextWindow, resolved.modelAlias),
          window: resolved.contextWindow,
          maxTokens: resolved.maxTokens,
        }),
      });
    } catch (err) {
      pushItem({
        id: nextId(),
        kind: 'system',
        level: 'error',
        text: t('tui.modelSwitchFailed', { error: errorMessage(err) }),
      });
    }
  };

  useInput(
    (input, key) => {
      if (!picker) return;
      if (key.upArrow) {
        setPicker((p) => (p ? { ...p, index: (p.index - 1 + p.options.length) % p.options.length } : p));
      } else if (key.downArrow) {
        setPicker((p) => (p ? { ...p, index: (p.index + 1) % p.options.length } : p));
      } else if (key.return) {
        const option = picker.options[picker.index];
        if (option) chooseModel(option);
      } else if (key.escape || (key.ctrl && input === 'c')) {
        setPicker(null);
      }
    },
    { isActive: picker !== null },
  );

  // ---- spinner ----
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => setSpinnerFrame((f) => (f + 1) % 10), 90);
    return () => clearInterval(timer);
  }, [busy]);

  // ---- 清屏（/clear、/resume）----
  const clearTranscript = (): void => {
    process.stdout.write('\x1b[2J\x1b[3J\x1b[H');
    itemRowCacheRef.current.rows.clear();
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

    // 直接输入 exit 也退出
    if (text.toLowerCase() === 'exit') {
      exit();
      return;
    }

    const slash = findSlashCommand(text, runtime.cwd);
    if (slash) {
      // /model 不带参数时打开交互式模型选择列表
      if (slash.command.name === 'model' && !slash.args.trim()) {
        openModelPicker();
        return;
      }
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

  const { columns, rows: termRows } = termSize;
  const rowCache = itemRowCacheRef.current;
  if (rowCache.columns !== columns) {
    rowCache.columns = columns;
    rowCache.rows.clear();
  }
  let staticRows = 0;
  for (const item of items) {
    let rowCount = rowCache.rows.get(item.id);
    if (rowCount === undefined) {
      rowCount = itemRows(item, columns);
      rowCache.rows.set(item.id, rowCount);
    }
    staticRows += rowCount;
  }
  const dynamicRows =
    liveRows(live, spinnerFrame, columns) +
    (approval ? approvalRows(approval, columns) : pickerRows(picker, columns) + 1 + inputRowCount) +
    statusRows({ ...stats, busy, spinnerFrame }, columns);
  // 预留 1 行给 Ink 非全屏输出末尾的换行光标行
  const spacerRows = Math.max(0, termRows - staticRows - dynamicRows - 1);

  return (
    <Box flexDirection="column">
      <Static key={generation} items={items} style={{ width: columns }}>
        {(item) => <ItemView key={item.id} item={item} />}
      </Static>
      <LiveView live={live} spinnerFrame={spinnerFrame} />
      {spacerRows > 0 ? <Box height={spacerRows} flexShrink={0} /> : null}
      {approval ? (
        <ApprovalPrompt state={approval} />
      ) : (
        <>
          {picker ? <ModelPicker state={picker} /> : null}
          <Box marginTop={1}>
            <InputBox
              active={!busy && picker === null}
              busy={busy}
              onSubmit={(text) => {
                void processInput(text);
              }}
              onAbort={() => runtime.abort()}
              onExit={() => exit()}
              complete={completeInput}
              placeholder={busy ? t('tui.placeholderBusy') : t('tui.placeholder')}
              columns={columns}
              onRowsChange={setInputRowCount}
              commands={commands}
            />
          </Box>
        </>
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
  // 开启 bracketed paste（DECSET 2004）：终端会把粘贴内容用 ESC[200~ … ESC[201~ 包裹，
  // InputBox 借此识别粘贴并折叠为占位符；退出时恢复
  const enableBracketedPaste = Boolean(process.stdout.isTTY);
  if (enableBracketedPaste) process.stdout.write('\x1b[?2004h');
  try {
    const instance = render(
      <App runtime={opts.runtime} initialPrompt={opts.initialPrompt} warnings={opts.warnings} />,
      {
        exitOnCtrlC: false,
      },
    );
    await instance.waitUntilExit();
  } finally {
    if (enableBracketedPaste) process.stdout.write('\x1b[?2004l');
  }
}
