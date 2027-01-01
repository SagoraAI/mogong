import { Box, render, useApp, useInput, useStdout } from 'ink';
import { useEffect, useRef, useState } from 'react';
import { estimateTextTokens } from '../agent/context.js';
import type { AgentEvent } from '../agent/loop.js';
import type { AgentRuntime } from '../agent/runtime.js';
import { type CommandResult, findSlashCommand, listCommands } from '../commands/registry.js';
import { DEFAULT_MODEL_ALIAS, resolveModelConfig } from '../config/settings.js';
import { errorMessage } from '../core/errors.js';
import { textOf, thinkingOf } from '../core/messages.js';
import { formatModelLabel } from '../core/model-label.js';
import { addUsage, emptyUsage, type Usage } from '../core/types.js';
import { VERSION } from '../core/version.js';
import { t } from '../i18n.js';
import type { ApprovalResponse } from '../permissions/engine.js';
import type { BackgroundTaskSnapshot } from '../tasks/background.js';
import { TranscriptViewport } from './components/transcript/index.js';
import {
  ApprovalPrompt,
  type ApprovalState,
  approvalRows,
  buildDisplayItems,
  cleanToolOutput,
  clickTogglesExpansion,
  completionVerbFor,
  EMPTY_LIVE,
  InputBox,
  itemPlainLines,
  itemRows,
  JumpToBottomHint,
  type LiveState,
  LiveView,
  liveRows,
  type ModelOption,
  ModelPicker,
  type ModelPickerState,
  pickerRows,
  RUNNING_STATUS_ROWS,
  RunningStatus,
  type SlashCommandHint,
  StatusBar,
  statusRows,
  TIP_COUNT,
  TIP_ROWS,
  TipLine,
  type TranscriptItem,
} from './components.js';
import {
  useCopyOnSelect,
  useExpansionState,
  useKeybindings,
  useTextSelection,
  useTranscriptViewport,
} from './hooks/index.js';
import { parseSgrMouse, type SgrMouseEvent, WHEEL_SCROLL_LINES } from './ink/scrollBox.js';
import type { SelectionPos } from './ink/selection.js';
import {
  buildStatusLinePayload,
  StatusLineController,
  type StatusLinePayload,
  validateStatusLineSettings,
} from './statusline/index.js';

export interface AppProps {
  runtime: AgentRuntime;
  initialPrompt?: string;
  warnings?: string[];
}

interface StatsState {
  version: string;
  provider: string;
  /** 展示用模型名（可能带 `[1m]` 后缀） */
  model: string;
  /** 原始模型名（状态行计价用） */
  rawModel: string;
  mode: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  contextTokens: number;
  contextWindow: number;
  contextRatio: number;
  sessionId: string;
}

function readStats(runtime: AgentRuntime): StatsState {
  const est = runtime.contextEstimate();
  return {
    version: VERSION,
    provider: runtime.providerName,
    model: formatModelLabel(runtime.model, runtime.contextWindow, runtime.modelAlias),
    rawModel: runtime.model,
    mode: runtime.permissions.mode,
    inputTokens: runtime.usage.inputTokens,
    outputTokens: runtime.usage.outputTokens,
    cacheReadTokens: runtime.usage.cacheReadTokens ?? 0,
    contextTokens: est.tokens,
    contextWindow: est.window,
    contextRatio: est.ratio,
    sessionId: runtime.sessionId,
  };
}

/** Bash 工具的展示信息：description 作为标题、command 作为运行中的 `$ command` 预览 */
function extractBashInfo(name: string, input: unknown): { description?: string; command?: string } {
  if (name !== 'Bash' || typeof input !== 'object' || input === null) return {};
  const rec = input as Record<string, unknown>;
  const description =
    typeof rec.description === 'string' && rec.description.trim() ? rec.description.trim() : undefined;
  const command = typeof rec.command === 'string' ? rec.command : undefined;
  return { description, command };
}

/** 后台命令完成通知发给模型的提示词（同时作为会话历史里的用户消息，TUI 不显示为 ❯ 用户消息） */
function backgroundNotificationPrompt(task: BackgroundTaskSnapshot): string {
  const status =
    task.status === 'completed'
      ? `completed (exit code ${task.exitCode ?? 0})`
      : task.exitCode === null
        ? 'failed'
        : `failed with exit code ${task.exitCode}`;
  const tail = task.output.trim().slice(-4000);
  return `[Background command "${task.description}" ${status}]\nCommand: ${task.command}\n${tail ? `Output:\n${tail}` : 'Output: (no output)'}`;
}

/** banner 第二行的计费/来源标签 */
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
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  // Ctrl+T 显示/隐藏待办
  const [showTodos, setShowTodos] = useState(true);
  // Ctrl+L 重绘：改变输出串以强制 Ink 重画整帧
  const [redrawNonce, setRedrawNonce] = useState(0);
  const [live, setLive] = useState<LiveState>(EMPTY_LIVE);
  const [approval, setApproval] = useState<ApprovalState | null>(null);
  const [picker, setPicker] = useState<ModelPickerState | null>(null);
  const [busy, setBusy] = useState(false);
  const [spinnerFrame, setSpinnerFrame] = useState(0);
  const [tipIndex, setTipIndex] = useState(0);
  const [stats, setStats] = useState<StatsState>(() => readStats(runtime));
  // 本轮（最近一回合）的累计用量：状态行的“本轮费用 / 缓存命中”用
  const [turnUsage, setTurnUsage] = useState<Usage>(() => emptyUsage());
  // 状态行外部数据（余额 / 外部命令输出）刷新后 +1，触发重绘
  const [, setStatusLineTick] = useState(0);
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
  const pendingBackgroundRef = useRef<BackgroundTaskSnapshot[]>([]);
  const turnSeqRef = useRef(0);
  const turnDoneReasonRef = useRef<string | null>(null);
  const liveRef = useRef<LiveState>(EMPTY_LIVE);
  const runningToolsRef = useRef(
    new Map<string, { name: string; summary: string; description?: string; command?: string; startedAt?: number }>(),
  );
  // 运行中实时状态的计时/计数（回合开始时间、思考阶段起止、已统计的 output tokens、当前消息的流式文本）
  const turnStartRef = useRef<number | null>(null);
  const thinkingStartRef = useRef<number | null>(null);
  const thinkingEndRef = useRef<number | null>(null);
  // 每次思考阶段计时（附到 assistant 条目上供回合摘要统计）
  const phaseStartRef = useRef<number | null>(null);
  const pendingThinkingMsRef = useRef(0);
  const turnTokensRef = useRef(0);
  // 本回合累计 usage（含缓存命中），用于状态行的本轮费用
  const turnUsageRef = useRef<Usage>(emptyUsage());
  const liveDeltaRef = useRef('');
  const approvalResolveRef = useRef<((resp: ApprovalResponse) => void) | null>(null);
  const initialPromptSentRef = useRef(false);
  const itemRowCacheRef = useRef<{ columns: number; rows: Map<number, number> }>({
    columns: 0,
    rows: new Map(),
  });
  // 流式增量按 40ms 合并刷新，避免每个 token 都触发一次 React 重绘
  const pendingDeltasRef = useRef<{ text: string; thinking: string }>({ text: '', thinking: '' });
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const plainLineCacheRef = useRef<{ columns: number; lines: Map<number, string[]> }>({
    columns: 0,
    lines: new Map(),
  });
  const { kb, resolveContexts } = useKeybindings();

  // ---- 状态行（settings.statusLine）：内建 HUD 或外部命令；未配置时沿用默认状态栏 ----
  const statusLineRef = useRef<StatusLineController | null>(null);
  if (!statusLineRef.current) {
    statusLineRef.current = new StatusLineController({
      settings: runtime.settings.statusLine,
      env: process.env,
      providerApiKeyEnv: runtime.profile.apiKeyEnv,
      providerApiKey: runtime.profile.apiKey,
      cwd: runtime.cwd,
      onUpdate: () => setStatusLineTick((n) => n + 1),
      onWarn: (message) => flashNotice(message),
    });
  }
  const statusLine = statusLineRef.current;
  const statusPayloadRef = useRef<StatusLinePayload | null>(null);
  useEffect(() => {
    for (const w of validateStatusLineSettings(runtime.settings.statusLine)) {
      pushItem({ id: nextId(), kind: 'system', level: 'warn', text: w });
    }
    return () => statusLine.dispose();
    // 仅在挂载 / 卸载时执行
  }, []);

  // ---- 转录视口与滚动状态（应用内滚动，贴底时自动跟随最新输出）----
  const { columns, rows: termRows } = termSize;
  const expansion = useExpansionState({
    onInvalidate: (id) => {
      if (id === undefined) {
        itemRowCacheRef.current.rows.clear();
        plainLineCacheRef.current.lines.clear();
      } else {
        itemRowCacheRef.current.rows.delete(id);
        plainLineCacheRef.current.lines.delete(id);
      }
    },
  });
  const { expandAll, isExpanded } = expansion;
  const rowCache = itemRowCacheRef.current;
  if (rowCache.columns !== columns) {
    rowCache.columns = columns;
    rowCache.rows.clear();
  }
  // 折叠式会话显示：默认把连续工具调用/思考合并成一行回合摘要，Ctrl+O 展开为明细
  const visibleBaseItems = showTodos ? items : items.filter((item) => item.kind !== 'todos');
  const displayItems = buildDisplayItems(visibleBaseItems, expandAll, busy);
  const itemRowsList: number[] = displayItems.map((item) => {
    let rowCount = rowCache.rows.get(item.id);
    if (rowCount === undefined) {
      rowCount = itemRows(item, columns, isExpanded(item.id));
      rowCache.rows.set(item.id, rowCount);
    }
    return rowCount;
  });
  const itemStarts: number[] = [];
  let totalTranscriptRows = 0;
  for (let i = 0; i < itemRowsList.length; i++) {
    itemStarts.push(totalTranscriptRows);
    totalTranscriptRows += itemRowsList[i]!;
  }
  const nowMs = Date.now();
  const runningElapsedMs = busy && turnStartRef.current !== null ? Math.max(0, nowMs - turnStartRef.current) : 0;
  const runningOutputTokens = busy ? turnTokensRef.current + estimateTextTokens(liveDeltaRef.current) : 0;
  const runningThoughtMs =
    busy && thinkingStartRef.current !== null && thinkingEndRef.current !== null
      ? thinkingEndRef.current - thinkingStartRef.current
      : null;
  const contentBelowBase =
    liveRows(live, spinnerFrame, columns, nowMs, expandAll) +
    (busy ? RUNNING_STATUS_ROWS : 0) +
    (!approval && !picker ? TIP_ROWS : 0) +
    (approval ? approvalRows(approval, columns) : pickerRows(picker, columns) + 1 + inputRowCount) +
    statusRows({ ...stats, busy, spinnerFrame }, columns);

  // ---- 状态行：本轮 payload（内建 HUD 渲染 / 作为外部命令的 stdin JSON）----
  const statusPayload = buildStatusLinePayload({
    version: stats.version,
    provider: stats.provider,
    model: stats.rawModel,
    modelLabel: stats.model,
    mode: stats.mode,
    notice: statusNotice,
    sessionId: stats.sessionId,
    busy,
    turnUsage,
    sessionUsage: {
      inputTokens: stats.inputTokens,
      outputTokens: stats.outputTokens,
      cacheReadTokens: stats.cacheReadTokens,
    },
    context: { tokens: stats.contextTokens, window: stats.contextWindow },
  });
  statusPayloadRef.current = statusPayload;
  const statusText = statusLine.render(statusPayload);
  const statusFingerprint = [
    stats.rawModel,
    stats.sessionId,
    stats.mode,
    stats.inputTokens,
    stats.outputTokens,
    stats.cacheReadTokens,
    stats.contextTokens,
    busy ? 1 : 0,
    turnUsage.inputTokens,
    turnUsage.outputTokens,
    turnUsage.cacheReadTokens ?? 0,
  ].join('|');
  useEffect(() => {
    const payload = statusPayloadRef.current;
    if (payload) statusLine.update(payload);
  }, [statusFingerprint, statusLine]);

  const scroll = useTranscriptViewport({
    termRows,
    contentBelowRows: contentBelowBase,
    totalRows: totalTranscriptRows,
    itemRowsList,
  });
  const { layout, range, newSinceScroll, jumpToBottom, scrollByRows, scrollToTop } = scroll;
  const visibleItems = displayItems.slice(range.first, range.last);
  // 提示行紧跟在视口下方，换算成屏幕行号（1-based）用于判断点击位置
  const hintScreenRow = termRows - (layout.viewportRows + layout.hintRows + contentBelowBase) + layout.viewportRows;

  // 展开条目会让内容变高：若此时正贴底跟随，展开的部分会被滚到视口上方看不到。
  // 因此展开时把视口顶部固定在原位置（退出跟随，显示“回到底部”提示），让内容在点击处向下展开。
  const anchorAfterExpand = (nextExpanded: boolean): void => {
    if (nextExpanded && layout.effectiveFollow) scroll.anchorAtCurrent();
  };
  const toggleExpanded = (id: number): void => {
    const next = expansion.toggleExpanded(id);
    anchorAfterExpand(next);
  };
  const toggleExpandAll = (): void => {
    expansion.toggleExpandAll();
  };
  // Ctrl+E（transcript 视图）：在全部展开与折叠预览之间切换，清空单条覆盖与缓存
  const toggleTranscriptShowAll = (): void => {
    expansion.toggleTranscriptShowAll();
  };
  // Ctrl+L：清屏并强制整帧重绘
  const performRedraw = (): void => {
    if (hasAnySelection()) clearSelection();
    stdout.write('\x1b[2J\x1b[3J\x1b[H');
    setRedrawNonce((n) => n + 1);
  };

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
    scroll.noteNewItem(item);
    setItems((prev) => [...prev, item]);
  };

  const refreshStats = (): void => {
    setStats(readStats(runtime));
  };

  // ---- 文本选择与复制 ----
  const itemIndexAtRow = (row: number): number => {
    for (let i = 0; i < displayItems.length; i++) {
      const start = itemStarts[i]!;
      if (row >= start && row < start + itemRowsList[i]!) return i;
    }
    return -1;
  };

  // 转录纯文本（用于选区高亮与复制）：按需用 ItemView 渲染取纯文本并缓存
  const transcriptLineAt = (row: number): string | undefined => {
    if (row < 0 || row >= totalTranscriptRows) return undefined;
    const idx = itemIndexAtRow(row);
    if (idx === -1) return undefined;
    const item = displayItems[idx]!;
    const cache = plainLineCacheRef.current;
    if (cache.columns !== columns) {
      cache.columns = columns;
      cache.lines.clear();
    }
    let lines = cache.lines.get(item.id);
    if (!lines) {
      lines = itemPlainLines(item, columns, isExpanded(item.id));
      cache.lines.set(item.id, lines);
    }
    return lines[row - itemStarts[idx]!];
  };

  const flashNotice = (text: string): void => {
    setStatusNotice(text);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => {
      noticeTimerRef.current = null;
      setStatusNotice(null);
    }, 2000);
  };

  useEffect(
    () => () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    },
    [],
  );

  const {
    clearSelection,
    copySelection,
    copySelectionNoClear,
    hasAnySelection,
    selectionActive,
    segmentsFor,
    operations,
    handleMouse: handleMouseSelection,
  } = useTextSelection({
    lineAt: transcriptLineAt,
    onCopied: (chars, method) =>
      flashNotice(method === 'tmux-buffer' ? t('tui.copyTmuxHint', { n: chars }) : t('tui.copiedChars', { n: chars })),
    onCopyFailed: (err) => flashNotice(t('tui.copyFailed', { error: errorMessage(err) })),
  });
  useCopyOnSelect(operations, true);

  const handleSelectionClick = (pos: SelectionPos, empty: boolean): boolean => {
    // 折叠形态：左键单击转录区任意位置切换到明细形态（点击展开交互）
    if (!expandAll) {
      clearSelection();
      toggleExpandAll();
      return true;
    }
    // 明细形态：点击可展开的工具结果/思考文本单独展开或收起；点击其他位置回到折叠形态
    const idx = itemIndexAtRow(pos.row);
    if (idx !== -1) {
      const item = displayItems[idx]!;
      const localRow = pos.row - itemStarts[idx]!;
      if (item.kind !== 'summary' && clickTogglesExpansion(item, localRow, columns, isExpanded(item.id))) {
        clearSelection();
        toggleExpanded(item.id);
        return true;
      }
      clearSelection();
      toggleExpandAll();
      return true;
    }
    if (empty) {
      clearSelection();
      return true;
    }
    return false;
  };

  // 鼠标：视口内左键按下开始选区、拖动扩展、松开复制；点击视口外或回底提示行单独处理
  const handleMouse = (mouse: SgrMouseEvent): void => {
    handleMouseSelection(mouse, {
      termRows,
      contentBelowRows: contentBelowBase,
      viewportRows: layout.viewportRows,
      hintRows: layout.hintRows,
      effectiveScrollTop: layout.effectiveScrollTop,
      columns,
      hintScreenRow,
      onHintClick: jumpToBottom,
      onClick: handleSelectionClick,
    });
  };

  useInput((input, key) => {
    const mouse = parseSgrMouse(input);
    if (mouse) {
      if (mouse.wheel === 'up') scrollByRows(-WHEEL_SCROLL_LINES);
      else if (mouse.wheel === 'down') scrollByRows(WHEEL_SCROLL_LINES);
      else handleMouse(mouse);
      return;
    }
    if (key.escape && hasAnySelection()) {
      clearSelection();
      return;
    }
    const interactive = !approval && !picker;
    const contexts = resolveContexts({ interactive, transcript: expandAll });
    const resolved = kb.resolve(input, key, contexts);
    const action = resolved.type === 'match' ? resolved.action : undefined;
    const page = Math.max(1, layout.viewportRows - 1);
    if (action) {
      switch (action) {
        case 'app:redraw':
          performRedraw();
          return;
        case 'app:toggleTodos':
          if (interactive) {
            if (hasAnySelection()) clearSelection();
            setShowTodos((v) => !v);
          }
          return;
        case 'app:toggleTranscript':
          if (interactive) {
            if (hasAnySelection()) clearSelection();
            toggleExpandAll();
          }
          return;
        case 'task:background':
          if (interactive) {
            if (hasAnySelection()) clearSelection();
            runtime.moveForegroundBashToBackground();
          }
          return;
        case 'selection:copy': {
          copySelection();
          return;
        }
        case 'chat:cycleMode':
          if (interactive && !busy) {
            if (hasAnySelection()) clearSelection();
            const next = runtime.cyclePermissionMode();
            refreshStats();
            flashNotice(t('tui.modeSwitched', { mode: next }));
          }
          return;
        case 'chat:modelPicker':
          if (interactive && !busy) {
            if (hasAnySelection()) clearSelection();
            openModelPicker();
          }
          return;
        case 'scroll:pageUp':
          scrollByRows(-page);
          return;
        case 'scroll:pageDown':
          scrollByRows(page);
          return;
        case 'scroll:top':
          scrollToTop();
          return;
        case 'scroll:bottom':
          jumpToBottom();
          return;
        case 'transcript:toggleShowAll':
          if (interactive && expandAll) {
            if (hasAnySelection()) clearSelection();
            toggleTranscriptShowAll();
          }
          return;
        case 'transcript:exit':
          // Esc/q 退出 transcript 视图由 InputBox 统一处理（避免与选区清除/输入冲突）
          return;
        default:
          break;
      }
    }
    // 开始输入 / 粘贴等其他按键时清除选区；Ctrl+C 由 InputBox 处理（有选区时复制）
    if (hasAnySelection() && !(key.ctrl && input === 'c')) clearSelection();
  });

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

  // ---- Tip 提示轮换（每 15 秒换一条）----
  useEffect(() => {
    const timer = setInterval(() => setTipIndex((i) => (i + 1) % TIP_COUNT), 15000);
    return () => clearInterval(timer);
  }, []);

  // ---- 清屏（/clear、/resume）----
  const clearTranscript = (): void => {
    itemRowCacheRef.current.rows.clear();
    plainLineCacheRef.current.lines.clear();
    clearSelection();
    expansion.reset();
    scroll.reset();
    setItems([]);
  };

  // ---- 运行一次 Agent 回合 ----
  const runAgentTurn = async (text: string, opts?: { hiddenUser?: boolean }): Promise<void> => {
    busyRef.current = true;
    setBusy(true);
    // 发送消息时回到最新输出并恢复跟随
    scroll.reset();
    if (!opts?.hiddenUser) pushItem({ id: nextId(), kind: 'user', text });
    liveRef.current = EMPTY_LIVE;
    setLive(EMPTY_LIVE);
    runningToolsRef.current.clear();
    turnStartRef.current = Date.now();
    turnDoneReasonRef.current = null;
    turnSeqRef.current += 1;
    thinkingStartRef.current = null;
    thinkingEndRef.current = null;
    phaseStartRef.current = null;
    pendingThinkingMsRef.current = 0;
    turnTokensRef.current = 0;
    turnUsageRef.current = emptyUsage();
    setTurnUsage(turnUsageRef.current);
    liveDeltaRef.current = '';

    const handleEvent = (ev: AgentEvent): void => {
      switch (ev.type) {
        case 'text_delta':
          liveDeltaRef.current += ev.text;
          if (thinkingStartRef.current !== null && thinkingEndRef.current === null) {
            thinkingEndRef.current = Date.now();
          }
          pendingDeltasRef.current.text += ev.text;
          scheduleLiveFlush();
          break;
        case 'thinking_delta':
          if (thinkingStartRef.current === null && thinkingEndRef.current === null) {
            thinkingStartRef.current = Date.now();
          }
          if (phaseStartRef.current === null) phaseStartRef.current = Date.now();
          liveDeltaRef.current += ev.text;
          pendingDeltasRef.current.thinking += ev.text;
          scheduleLiveFlush();
          break;
        case 'message': {
          const textContent = textOf(ev.message);
          const think = thinkingOf(ev.message);
          if (thinkingStartRef.current !== null && thinkingEndRef.current === null) {
            thinkingEndRef.current = Date.now();
          }
          let thinkingMs = pendingThinkingMsRef.current;
          if (phaseStartRef.current !== null) {
            thinkingMs += Math.max(0, Date.now() - phaseStartRef.current);
            phaseStartRef.current = null;
          }
          pendingThinkingMsRef.current = 0;
          turnTokensRef.current += ev.usage.outputTokens;
          turnUsageRef.current = addUsage(turnUsageRef.current, ev.usage);
          setTurnUsage(turnUsageRef.current);
          liveDeltaRef.current = '';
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
              thinkingMs: think.trim() ? Math.max(1, thinkingMs) : undefined,
            });
          }
          refreshStats();
          break;
        }
        case 'tool_start': {
          const info = {
            name: ev.name,
            summary: ev.summary,
            startedAt: Date.now(),
            ...extractBashInfo(ev.name, ev.input),
          };
          runningToolsRef.current.set(ev.id, info);
          if (thinkingStartRef.current !== null && thinkingEndRef.current === null) {
            thinkingEndRef.current = Date.now();
          }
          if (phaseStartRef.current !== null) {
            pendingThinkingMsRef.current += Math.max(0, Date.now() - phaseStartRef.current);
            phaseStartRef.current = null;
          }
          setLiveState((prev) => ({ ...prev, tool: info }));
          break;
        }
        case 'tool_end': {
          const running = runningToolsRef.current.get(ev.id);
          runningToolsRef.current.delete(ev.id);
          const remaining = [...runningToolsRef.current.values()].pop() ?? null;
          setLiveState((prev) => ({ ...prev, tool: remaining }));
          pushItem({
            id: nextId(),
            kind: 'tool',
            name: ev.name,
            summary: running?.summary ?? ev.name,
            description: running?.description,
            command: running?.command,
            status: ev.denied ? 'denied' : ev.result.isError ? 'error' : 'done',
            output: ev.result.display ?? cleanToolOutput(ev.name, ev.result.content),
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
        case 'done':
          turnDoneReasonRef.current = ev.reason;
          break;
        case 'permission_request':
        case 'turn_start':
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
      runningToolsRef.current.clear();
      if (thinkingStartRef.current !== null && thinkingEndRef.current === null) {
        thinkingEndRef.current = Date.now();
      }
      phaseStartRef.current = null;
      pendingThinkingMsRef.current = 0;
      // 回合正常完成：追加完成行 `✻ Cogitated for 5m 50s · done 7:41`
      const doneReason = turnDoneReasonRef.current;
      const startedAt = turnStartRef.current;
      if (startedAt !== null && (doneReason === 'completed' || doneReason === 'max_turns')) {
        const endedAt = Date.now();
        pushItem({
          id: nextId(),
          kind: 'completion',
          verb: completionVerbFor(`${runtime.sessionId}:${turnSeqRef.current}`),
          durationMs: Math.max(0, endedAt - startedAt),
          doneAt: endedAt,
        });
      }
      turnStartRef.current = null;
      if (approvalResolveRef.current) {
        const resolve = approvalResolveRef.current;
        approvalResolveRef.current = null;
        setApproval(null);
        resolve({ approved: false, reason: t('tui.runEnded') });
      }
      refreshStats();
      // 处理本轮运行期间完成的后台命令通知（空闲后自动继续对话）
      const queued = pendingBackgroundRef.current.shift();
      if (queued) {
        setTimeout(() => {
          if (!busyRef.current) void runAgentTurn(backgroundNotificationPrompt(queued), { hiddenUser: true });
        }, 0);
      }
    }
  };

  // ---- 后台命令完成通知：显示通知行，并在空闲时自动开启下一轮把结果交给模型 ----
  useEffect(() => {
    return runtime.backgroundTasks.subscribe((task) => {
      if (task.status === 'running') return;
      pushItem({
        id: nextId(),
        kind: 'background',
        description: task.description,
        status: task.status,
        exitCode: task.exitCode,
      });
      if (busyRef.current) {
        pendingBackgroundRef.current.push(task);
      } else {
        void runAgentTurn(backgroundNotificationPrompt(task), { hiddenUser: true });
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runtime]);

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

  const selectionOverlay = segmentsFor(layout.effectiveScrollTop, layout.viewportRows, columns);

  return (
    <Box flexDirection="column">
      <TranscriptViewport
        viewportRows={layout.viewportRows}
        columns={columns}
        innerOffset={range.innerOffset}
        visibleItems={visibleItems}
        isExpanded={isExpanded}
        selectionOverlay={selectionOverlay}
      />
      {layout.hintRows > 0 ? <JumpToBottomHint columns={columns} newCount={newSinceScroll} /> : null}
      <LiveView live={live} columns={columns} now={nowMs} showThinking={expandAll} />
      {busy ? (
        <RunningStatus
          columns={columns}
          spinnerFrame={spinnerFrame}
          elapsedMs={runningElapsedMs}
          outputTokens={runningOutputTokens}
          thoughtMs={runningThoughtMs}
        />
      ) : null}
      {!approval && !picker ? <TipLine columns={columns} index={tipIndex} /> : null}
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
              onCopySelection={() => copySelection().length > 0}
              onRightClick={() => copySelectionNoClear().length > 0}
              onNotice={flashNotice}
              transcriptMode={expandAll}
              selectionActive={selectionActive}
              onExitTranscript={() => {
                if (hasAnySelection()) {
                  clearSelection();
                  return;
                }
                if (expandAll) toggleExpandAll();
              }}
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
        notice={statusNotice}
        redrawNonce={redrawNonce}
        statusText={statusText}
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
  // 终端模式（退出时恢复）：
  // - bracketed paste（DECSET 2004）：粘贴内容被 ESC[200~ … ESC[201~ 包裹，InputBox 据此折叠为占位符
  // - SGR 鼠标上报（DECSET 1002 + 1006）：滚轮滚动、拖动选择文本自动复制、点击回底提示跳转
  //   （1002 = 按键事件追踪，含按住拖动；原生终端选择需按住 Shift）
  const enableTerminalModes = Boolean(process.stdout.isTTY);
  if (enableTerminalModes) process.stdout.write('\x1b[?2004h\x1b[?1002h\x1b[?1006h');
  try {
    const instance = render(
      <App runtime={opts.runtime} initialPrompt={opts.initialPrompt} warnings={opts.warnings} />,
      {
        exitOnCtrlC: false,
      },
    );
    await instance.waitUntilExit();
  } finally {
    if (enableTerminalModes) process.stdout.write('\x1b[?1006l\x1b[?1002l\x1b[?2004l');
  }
}
