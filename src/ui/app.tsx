import { Box, render, Text, useApp, useInput, useStdout } from 'ink';
import { useEffect, useRef, useState } from 'react';
import { estimateTextTokens } from '../agent/context.js';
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
import { copyToClipboard } from '../utils/clipboard.js';
import {
  ApprovalPrompt,
  type ApprovalState,
  approvalRows,
  EMPTY_LIVE,
  InputBox,
  ItemView,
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
  resultPreview,
  type SlashCommandHint,
  StatusBar,
  statusRows,
  type TranscriptItem,
} from './components.js';
import {
  computeScrollLayout,
  parseSgrMouse,
  type SgrMouseEvent,
  visibleItemRange,
  WHEEL_SCROLL_LINES,
} from './scroll.js';
import { type Selection, type SelectionPos, selectionIsEmpty, selectionSegments, selectionText } from './selection.js';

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

/** Bash 工具的展示信息：description 作为标题、command 作为运行中的 `$ command` 预览 */
function extractBashInfo(name: string, input: unknown): { description?: string; command?: string } {
  if (name !== 'Bash' || typeof input !== 'object' || input === null) return {};
  const rec = input as Record<string, unknown>;
  const description =
    typeof rec.description === 'string' && rec.description.trim() ? rec.description.trim() : undefined;
  const command = typeof rec.command === 'string' ? rec.command : undefined;
  return { description, command };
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
  const [follow, setFollow] = useState(true);
  const [scrollTop, setScrollTop] = useState(0);
  const [newSinceScroll, setNewSinceScroll] = useState(0);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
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
  const runningToolsRef = useRef(
    new Map<string, { name: string; summary: string; description?: string; command?: string }>(),
  );
  // 运行中实时状态的计时/计数（回合开始时间、思考阶段起止、已统计的 output tokens、当前消息的流式文本）
  const turnStartRef = useRef<number | null>(null);
  const thinkingStartRef = useRef<number | null>(null);
  const thinkingEndRef = useRef<number | null>(null);
  const turnTokensRef = useRef(0);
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
  const scrolledUpRef = useRef(false);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const plainLineCacheRef = useRef<{ columns: number; lines: Map<number, string[]> }>({
    columns: 0,
    lines: new Map(),
  });

  // ---- 转录视口与滚动状态（应用内滚动，贴底时自动跟随最新输出）----
  const { columns, rows: termRows } = termSize;
  const rowCache = itemRowCacheRef.current;
  if (rowCache.columns !== columns) {
    rowCache.columns = columns;
    rowCache.rows.clear();
  }
  const itemRowsList: number[] = items.map((item) => {
    let rowCount = rowCache.rows.get(item.id);
    if (rowCount === undefined) {
      rowCount = itemRows(item, columns);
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
  const runningElapsedMs = busy && turnStartRef.current !== null ? Math.max(0, Date.now() - turnStartRef.current) : 0;
  const runningOutputTokens = busy ? turnTokensRef.current + estimateTextTokens(liveDeltaRef.current) : 0;
  const runningThoughtMs =
    busy && thinkingStartRef.current !== null && thinkingEndRef.current !== null
      ? thinkingEndRef.current - thinkingStartRef.current
      : null;
  const contentBelowBase =
    liveRows(live, spinnerFrame, columns) +
    (busy ? RUNNING_STATUS_ROWS : 0) +
    (approval ? approvalRows(approval, columns) : pickerRows(picker, columns) + 1 + inputRowCount) +
    statusRows({ ...stats, busy, spinnerFrame }, columns);
  const layout = computeScrollLayout({
    termRows,
    contentBelowRows: contentBelowBase,
    totalRows: totalTranscriptRows,
    follow,
    scrollTop,
  });
  scrolledUpRef.current = !layout.effectiveFollow;
  const range = visibleItemRange(itemRowsList, layout.effectiveScrollTop, layout.viewportRows);
  const visibleItems = items.slice(range.first, range.last);
  // 提示行紧跟在视口下方，换算成屏幕行号（1-based）用于判断点击位置
  const hintScreenRow = termRows - (layout.viewportRows + layout.hintRows + contentBelowBase) + layout.viewportRows;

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
    if (scrolledUpRef.current && (item.kind === 'user' || item.kind === 'assistant')) {
      setNewSinceScroll((n) => n + 1);
    }
    setItems((prev) => [...prev, item]);
  };

  const refreshStats = (): void => {
    setStats(readStats(runtime));
  };

  // ---- 滚动操作（滚轮 / PgUp/PgDn / Ctrl+Home/Ctrl+End / 点击回底提示）----
  const jumpToBottom = (): void => {
    scrolledUpRef.current = false;
    setFollow(true);
    setScrollTop(layout.bottomTop);
    setNewSinceScroll(0);
  };

  const scrollByRows = (delta: number): void => {
    const base = layout.effectiveFollow ? layout.bottomTop : layout.effectiveScrollTop;
    const next = Math.max(0, Math.min(layout.bottomTop, base + delta));
    if (next >= layout.bottomTop) jumpToBottom();
    else {
      setFollow(false);
      setScrollTop(next);
    }
  };

  const scrollToTop = (): void => {
    if (layout.bottomTop <= 0) {
      jumpToBottom();
      return;
    }
    setFollow(false);
    setScrollTop(0);
  };

  // ---- 文本选择与复制 ----
  // 转录纯文本（用于选区高亮与复制）：按需用 ItemView 渲染取纯文本并缓存
  const transcriptLineAt = (row: number): string | undefined => {
    if (row < 0 || row >= totalTranscriptRows) return undefined;
    let idx = -1;
    for (let i = 0; i < items.length; i++) {
      const start = itemStarts[i]!;
      if (row >= start && row < start + itemRowsList[i]!) {
        idx = i;
        break;
      }
    }
    if (idx === -1) return undefined;
    const item = items[idx]!;
    const cache = plainLineCacheRef.current;
    if (cache.columns !== columns) {
      cache.columns = columns;
      cache.lines.clear();
    }
    let lines = cache.lines.get(item.id);
    if (!lines) {
      lines = itemPlainLines(item, columns);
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

  const copySelection = (sel: Selection): void => {
    const text = selectionText(sel, transcriptLineAt);
    if (!text) return;
    const chars = Array.from(text).length;
    try {
      const res = copyToClipboard(text);
      flashNotice(
        res.method === 'tmux-buffer' ? t('tui.copyTmuxHint', { n: chars }) : t('tui.copiedChars', { n: chars }),
      );
    } catch (err) {
      flashNotice(t('tui.copyFailed', { error: errorMessage(err) }));
    }
  };

  // 鼠标：视口内按下开始选区、拖动扩展、松开复制；点击视口外或 Esc 清除选区
  const handleMouse = (mouse: SgrMouseEvent): void => {
    if (layout.viewportRows <= 0) return;
    const frameHeight = layout.viewportRows + layout.hintRows + contentBelowBase;
    const viewportTop = termRows - frameHeight; // 视口首行对应的屏幕行号（1-based）
    const viewportBottom = viewportTop + layout.viewportRows - 1;
    const inViewport = mouse.y >= viewportTop && mouse.y <= viewportBottom && mouse.x >= 1 && mouse.x <= columns;
    const cellAt = (m: SgrMouseEvent): SelectionPos => {
      const row = Math.max(
        layout.effectiveScrollTop,
        Math.min(layout.effectiveScrollTop + layout.viewportRows - 1, layout.effectiveScrollTop + (m.y - viewportTop)),
      );
      const col = Math.max(0, Math.min(columns - 1, m.x - 1));
      return { row, col };
    };
    if (mouse.leftPress) {
      if (inViewport) {
        const cell = cellAt(mouse);
        setSelection({ anchor: cell, focus: cell });
        return;
      }
      if (selection) setSelection(null);
      if (layout.hintRows > 0 && mouse.y === hintScreenRow) jumpToBottom();
      return;
    }
    if (mouse.leftDrag) {
      if (!selection) return;
      setSelection({ anchor: selection.anchor, focus: cellAt(mouse) });
      return;
    }
    if (mouse.leftRelease) {
      if (!selection) return;
      if (selectionIsEmpty(selection)) {
        setSelection(null);
        return;
      }
      copySelection(selection);
    }
  };

  useInput((input, key) => {
    const mouse = parseSgrMouse(input);
    if (mouse) {
      if (mouse.wheel === 'up') scrollByRows(-WHEEL_SCROLL_LINES);
      else if (mouse.wheel === 'down') scrollByRows(WHEEL_SCROLL_LINES);
      else handleMouse(mouse);
      return;
    }
    if (key.escape && selection) {
      setSelection(null);
      return;
    }
    const page = Math.max(1, layout.viewportRows - 1);
    if (key.pageUp) {
      scrollByRows(-page);
      return;
    }
    if (key.pageDown) {
      scrollByRows(page);
      return;
    }
    if (key.ctrl && key.home) {
      scrollToTop();
      return;
    }
    if (key.ctrl && key.end) jumpToBottom();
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

  // ---- 清屏（/clear、/resume）----
  const clearTranscript = (): void => {
    itemRowCacheRef.current.rows.clear();
    plainLineCacheRef.current.lines.clear();
    scrolledUpRef.current = false;
    setSelection(null);
    setFollow(true);
    setScrollTop(0);
    setNewSinceScroll(0);
    setItems([]);
  };

  // ---- 运行一次 Agent 回合 ----
  const runAgentTurn = async (text: string): Promise<void> => {
    busyRef.current = true;
    setBusy(true);
    // 发送消息时回到最新输出并恢复跟随
    scrolledUpRef.current = false;
    setFollow(true);
    setScrollTop(0);
    setNewSinceScroll(0);
    pushItem({ id: nextId(), kind: 'user', text });
    liveRef.current = EMPTY_LIVE;
    setLive(EMPTY_LIVE);
    runningToolsRef.current.clear();
    turnStartRef.current = Date.now();
    thinkingStartRef.current = null;
    thinkingEndRef.current = null;
    turnTokensRef.current = 0;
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
          turnTokensRef.current += ev.usage.outputTokens;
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
            });
          }
          refreshStats();
          break;
        }
        case 'tool_start': {
          const info = { name: ev.name, summary: ev.summary, ...extractBashInfo(ev.name, ev.input) };
          runningToolsRef.current.set(ev.id, info);
          if (thinkingStartRef.current !== null && thinkingEndRef.current === null) {
            thinkingEndRef.current = Date.now();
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
      runningToolsRef.current.clear();
      if (thinkingStartRef.current !== null && thinkingEndRef.current === null) {
        thinkingEndRef.current = Date.now();
      }
      turnStartRef.current = null;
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

  const selectionOverlay = selection
    ? selectionSegments(selection, transcriptLineAt, layout.effectiveScrollTop, layout.viewportRows, columns)
    : [];

  return (
    <Box flexDirection="column">
      {layout.viewportRows > 0 ? (
        <Box height={layout.viewportRows} width={columns} overflow="hidden" flexDirection="column" flexShrink={0}>
          <Box flexDirection="column" flexShrink={0} marginTop={-range.innerOffset}>
            {visibleItems.map((item) => (
              <ItemView key={item.id} item={item} />
            ))}
          </Box>
          {selectionOverlay.map((seg) => (
            <Box key={`sel-${seg.row}-${seg.col}`} position="absolute" marginTop={seg.row} marginLeft={seg.col}>
              <Text inverse>{seg.text}</Text>
            </Box>
          ))}
        </Box>
      ) : null}
      {layout.hintRows > 0 ? <JumpToBottomHint columns={columns} newCount={newSinceScroll} /> : null}
      <LiveView live={live} />
      {busy ? (
        <RunningStatus
          columns={columns}
          spinnerFrame={spinnerFrame}
          elapsedMs={runningElapsedMs}
          outputTokens={runningOutputTokens}
          thoughtMs={runningThoughtMs}
        />
      ) : null}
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
        notice={statusNotice}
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
