import { Box, Text, useInput } from 'ink';
import { useLayoutEffect, useRef, useState } from 'react';
import stringWidth from 'string-width';
import wrapAnsi from 'wrap-ansi';
import { getLocale, t } from '../i18n.js';
import type { TodoItem } from '../tools/types.js';
import {
  atomsToDisplay,
  atomsToText,
  charAtom,
  charAtoms,
  createPasteAtom,
  type InputAtom,
  normalizePastedText,
  PASTE_COLLAPSE_CHARS,
  type PasteStreamState,
  shouldCollapsePaste,
  stepPasteStream,
  trailingReturnText,
} from './input-buffer.js';
import { isSgrMouseInput } from './scroll.js';

export const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

export function truncate(s: string, max: number): string {
  const chars = Array.from(s);
  if (chars.length <= max) return s;
  return `${chars.slice(0, Math.max(0, max - 1)).join('')}…`;
}

export function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/** 工具结果的紧凑预览：最多 3 行，每行 ≤120 字符 */
export function resultPreview(content: string, maxLines = 3): string[] {
  const lines = content
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);
  const picked = lines.slice(0, maxLines).map((l) => truncate(l, 120));
  if (lines.length > maxLines) picked.push(t('tui.moreLines', { n: lines.length }));
  return picked.length > 0 ? picked : [t('tui.noOutput')];
}

export type TranscriptItem =
  | { id: number; kind: 'user'; text: string }
  | { id: number; kind: 'assistant'; text: string; thinking?: string }
  | {
      id: number;
      kind: 'tool';
      name: string;
      summary: string;
      /** Bash 等工具的简短描述：有值时标题直接显示描述（不再显示 name(summary)） */
      description?: string;
      /** Bash 命令原文（运行中显示 `$ command` 预览） */
      command?: string;
      status: 'done' | 'error' | 'denied';
      preview: string[];
      durationMs: number;
    }
  | { id: number; kind: 'todos'; todos: TodoItem[] }
  | { id: number; kind: 'system'; level: 'info' | 'warn' | 'error'; text: string }
  | {
      id: number;
      kind: 'banner';
      version: string;
      provider: string;
      model: string;
      cwd: string;
      billing: string;
    };

export interface LiveState {
  assistantText: string;
  thinking: string;
  tool: { name: string; summary: string; description?: string; command?: string } | null;
}

export const EMPTY_LIVE: LiveState = { assistantText: '', thinking: '', tool: null };

export interface ApprovalState {
  toolName: string;
  summary: string;
  reason?: string;
}

/** 提线木偶「木头人」：提线板 + 木偶，呼应「墨工」的手艺意象 */
export const LOGO_ART = ['  (o_o)', ' ───┼───', '   / \\'].join('\n');

export function ItemView({ item }: { item: TranscriptItem }) {
  switch (item.kind) {
    case 'banner':
      return (
        <Box marginTop={1} flexDirection="row" alignItems="center">
          <Box flexShrink={0}>
            <Text color="yellow">{LOGO_ART}</Text>
          </Box>
          <Box marginLeft={2} flexDirection="column" flexShrink={1}>
            <Text>
              <Text bold color="cyan">
                墨工 Mogong
              </Text>
              <Text dimColor> v{item.version}</Text>
            </Text>
            <Text dimColor>
              {item.provider}/{item.model} · {item.billing}
            </Text>
            <Text dimColor>{item.cwd}</Text>
          </Box>
        </Box>
      );
    case 'user':
      return (
        <Box marginTop={1}>
          <Text>
            <Text color="cyan" bold>
              ❯{' '}
            </Text>
            {item.text}
          </Text>
        </Box>
      );
    case 'assistant':
      return (
        <Box marginTop={1} flexDirection="column">
          {item.thinking ? (
            <Text dimColor>
              ✻ {t('tui.thinking')}
              {truncate(oneLine(item.thinking), 160)}
            </Text>
          ) : null}
          {item.text ? <Text>{item.text}</Text> : null}
        </Box>
      );
    case 'tool': {
      const color: 'green' | 'red' | 'gray' =
        item.status === 'done' ? 'green' : item.status === 'error' ? 'red' : 'gray';
      return (
        <Box marginTop={1} flexDirection="column">
          <Text>
            <Text color={color}>● </Text>
            {item.description ? (
              <Text bold>{item.description}</Text>
            ) : (
              <>
                <Text bold>{item.name}</Text>
                <Text>
                  (<Text dimColor>{item.summary}</Text>)
                </Text>
              </>
            )}
            {item.durationMs > 0 ? <Text dimColor> · {formatDuration(item.durationMs)}</Text> : null}
            {item.status === 'denied' ? <Text color="gray"> · {t('tui.denied')}</Text> : null}
          </Text>
          {item.preview.map((line, i) => (
            <Text key={i} dimColor>
              {i === 0 ? '  ⎿ ' : '    '}
              {line}
            </Text>
          ))}
        </Box>
      );
    }
    case 'todos':
      return (
        <Box marginTop={1} flexDirection="column">
          {item.todos.map((t, i) => {
            const icon = t.status === 'completed' ? '☑' : t.status === 'in_progress' ? '◐' : '☐';
            const color: 'green' | 'yellow' | undefined =
              t.status === 'completed' ? 'green' : t.status === 'in_progress' ? 'yellow' : undefined;
            return (
              <Text key={i} color={color}>
                {icon} {t.content}
                {t.status === 'in_progress' && t.activeForm ? `（${t.activeForm}）` : ''}
              </Text>
            );
          })}
        </Box>
      );
    case 'system': {
      const color: 'red' | 'yellow' | 'gray' =
        item.level === 'error' ? 'red' : item.level === 'warn' ? 'yellow' : 'gray';
      const prefix = item.level === 'error' ? '✖' : item.level === 'warn' ? '⚠' : 'ℹ';
      return (
        <Box marginTop={1}>
          <Text color={color}>
            {prefix} {item.text}
          </Text>
        </Box>
      );
    }
  }
}

export function LiveView({ live }: { live: LiveState }) {
  if (!live.tool && !live.thinking && !live.assistantText) return null;
  return (
    <Box flexDirection="column" marginTop={1}>
      {live.tool ? (
        <>
          <Text>
            <Text color="yellow">● </Text>
            {live.tool.description ? (
              <Text bold>{live.tool.description}</Text>
            ) : (
              <>
                <Text bold>{live.tool.name}</Text>
                <Text>
                  (<Text dimColor>{live.tool.summary}</Text>)
                </Text>
              </>
            )}
          </Text>
          {live.tool.name === 'Bash' && live.tool.description && live.tool.command ? (
            <Text dimColor>{`  ⎿ $ ${live.tool.command}`}</Text>
          ) : null}
        </>
      ) : null}
      {live.thinking ? <Text dimColor>✻ {truncate(oneLine(live.thinking), 240)}</Text> : null}
      {live.assistantText ? <Text>{live.assistantText}</Text> : null}
    </Box>
  );
}

const RUNNING_VERBS: Record<'zh' | 'en', string[]> = {
  zh: ['思考中', '酝酿中', '推演中', '梳理中', '琢磨中', '构思中'],
  en: ['Thinking', 'Pondering', 'Metamorphosing', 'Synthesizing', 'Weaving', 'Brewing'],
};

export function formatElapsedSeconds(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 60) return `${total}s`;
  return `${Math.floor(total / 60)}m${total % 60}s`;
}

export interface RunningStatusProps {
  columns: number;
  spinnerFrame: number;
  elapsedMs: number;
  outputTokens: number;
  /** 思考阶段耗时（思考结束后传入），未结束/未思考为 null */
  thoughtMs: number | null;
}

/** 运行中实时状态行占用的行数（marginTop + 单行） */
export const RUNNING_STATUS_ROWS = 2;

/** 运行中的实时状态行：旋转动词 + (已用时 · 已生成 tokens · 思考用时) */
export function RunningStatus({ columns, spinnerFrame, elapsedMs, outputTokens, thoughtMs }: RunningStatusProps) {
  const verbs = RUNNING_VERBS[getLocale()];
  const verb = verbs[Math.floor(elapsedMs / 3000) % verbs.length]!;
  const parts = [formatElapsedSeconds(elapsedMs), t('tui.runningTokens', { n: outputTokens })];
  if (thoughtMs !== null) {
    const secs = Math.round(thoughtMs / 1000);
    if (secs >= 1) parts.push(t('tui.runningThought', { n: secs }));
  }
  return (
    <Box width={columns} flexShrink={0} marginTop={1}>
      <Text wrap="truncate-end">
        <Text color="cyan">{SPINNER[spinnerFrame % SPINNER.length]}</Text> <Text>{verb}…</Text>{' '}
        <Text dimColor>({parts.join(' · ')})</Text>
      </Text>
    </Box>
  );
}

/** 转录视口上滚时显示的回底提示行（点击该行或 Ctrl+End 回到最新输出） */
export function JumpToBottomHint({ columns, newCount }: { columns: number; newCount: number }) {
  const text =
    newCount <= 0
      ? t('tui.jumpToBottom')
      : newCount === 1
        ? t('tui.jumpToBottomNewOne')
        : t('tui.jumpToBottomNew', { n: newCount });
  return (
    <Box justifyContent="center" width={columns} flexShrink={0}>
      <Text color="cyan" wrap="truncate-end">
        {text}
      </Text>
    </Box>
  );
}

export function ApprovalPrompt({ state }: { state: ApprovalState }) {
  return (
    <Box flexDirection="column" marginTop={1} borderStyle="round" borderColor="yellow" paddingX={1}>
      <Text color="yellow" bold>
        {t('tui.approvalTitle', { tool: state.toolName })}
      </Text>
      <Text>{state.summary}</Text>
      {state.reason ? <Text dimColor>{state.reason}</Text> : null}
      <Text>{t('tui.approvalHint')}</Text>
    </Box>
  );
}

export interface ModelOption {
  provider: string;
  model: string;
  /** 展示用模型名（如 deepseek-flash[1m]），缺省用实际 model */
  displayModel?: string;
  current: boolean;
}

export interface ModelPickerState {
  options: ModelOption[];
  index: number;
}

function modelOptionText(opt: ModelOption): string {
  return `${opt.provider}/${opt.displayModel ?? opt.model}${opt.current ? ` ${t('tui.modelCurrent')}` : ''}`;
}

export function ModelPicker({ state }: { state: ModelPickerState }) {
  return (
    <Box flexDirection="column" marginTop={1} borderStyle="round" borderColor="cyan" paddingX={1}>
      <Text color="cyan" bold>
        {t('tui.modelPickerTitle')}
      </Text>
      {state.options.map((opt, i) => {
        const selected = i === state.index;
        return (
          <Text key={`${opt.provider}/${opt.model}`} color={selected ? 'cyan' : undefined} bold={selected}>
            {selected ? '❯ ' : '  '}
            {modelOptionText(opt)}
          </Text>
        );
      })}
      <Text dimColor>{t('tui.modelPickerHint')}</Text>
    </Box>
  );
}

export interface StatusBarProps {
  version: string;
  provider: string;
  model: string;
  mode: string;
  inputTokens: number;
  outputTokens: number;
  contextRatio: number;
  sessionId: string;
  busy: boolean;
  spinnerFrame: number;
  /** 临时提示（如“已复制 N 字符”），显示时替换 mode 位置 */
  notice?: string | null;
}

export function StatusBar(props: StatusBarProps) {
  const pct = Math.round(Math.max(0, Math.min(1, props.contextRatio)) * 100);
  return (
    <Box justifyContent="space-between" width="100%" marginTop={1}>
      <Text dimColor wrap="truncate-end">
        ✻ mogong v{props.version} · {props.provider}/{props.model} · {props.notice ?? props.mode}
      </Text>
      <Text dimColor wrap="truncate-end">
        {props.busy ? `${t('tui.runningEsc')} · ` : ''}↑{formatTokens(props.inputTokens)} ↓
        {formatTokens(props.outputTokens)} · ctx {pct}% · {props.sessionId}
      </Text>
    </Box>
  );
}

export interface SlashCommandHint {
  name: string;
  description: string;
  usage?: string;
}

export interface InputBoxProps {
  active: boolean;
  busy: boolean;
  onSubmit: (text: string) => void;
  onAbort: () => void;
  onExit: () => void;
  /** Tab 补全：返回补全后的整行文本，undefined 表示无可补全 */
  complete?: (value: string) => string | undefined;
  placeholder?: string;
  /** 终端列数，用于估算输入框高度 */
  columns: number;
  /** 输入框高度变化（行数，含自动换行与命令提示） */
  onRowsChange?: (rows: number) => void;
  /** 斜杠命令列表：输入 / 时显示匹配提示 */
  commands?: SlashCommandHint[];
}

const SUGGESTION_MAX = 8;

function matchSuggestions(value: string, commands?: SlashCommandHint[]): SlashCommandHint[] {
  if (!commands || commands.length === 0) return [];
  if (!value.startsWith('/') || /\s/.test(value)) return [];
  const query = value.slice(1).toLowerCase();
  return commands.filter((c) => c.name.toLowerCase().startsWith(query));
}

function suggestionRows(matches: SlashCommandHint[]): number {
  if (matches.length === 0) return 0;
  const footer = matches.length > SUGGESTION_MAX ? 1 : 0;
  return 1 + Math.min(matches.length, SUGGESTION_MAX) + footer; // 间隔 + 列表行 + 底部提示
}

export function InputBox({
  active,
  busy,
  onSubmit,
  onAbort,
  onExit,
  complete,
  placeholder,
  columns,
  onRowsChange,
  commands,
}: InputBoxProps) {
  const [atoms, setAtoms] = useState<InputAtom[]>([]);
  const [cursor, setCursor] = useState(0);
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  const [suggestIdx, setSuggestIdx] = useState(0);
  const [suggestDismissed, setSuggestDismissed] = useState(false);
  const pasteStateRef = useRef<PasteStreamState>({ active: false, buffer: '' });
  const pasteIdRef = useRef(0);
  const displayText = atomsToDisplay(atoms);

  const suggestions = active && !suggestDismissed ? matchSuggestions(displayText, commands) : [];
  const activeIdx = suggestions.length > 0 ? Math.min(suggestIdx, suggestions.length - 1) : -1;
  const display = atoms.length > 0 ? displayText : (placeholder ?? '');
  // 输入框上下两条横线（边框）占 2 行
  const rows = inputRows(display, columns) + suggestionRows(suggestions) + 2;
  useLayoutEffect(() => {
    onRowsChange?.(rows);
  }, [rows, onRowsChange]);

  const setBuffer = (next: InputAtom[], nextCursor: number): void => {
    const nextText = atomsToDisplay(next);
    const nextDisplay = nextText.length > 0 ? nextText : (placeholder ?? '');
    const nextSuggestions = active ? matchSuggestions(nextText, commands) : [];
    // 同步通知父组件输入框高度（含命令提示与边框），让 spacer 在同一帧更新，避免终端滚屏
    onRowsChange?.(inputRows(nextDisplay, columns) + suggestionRows(nextSuggestions) + 2);
    setAtoms(next);
    setCursor(Math.max(0, Math.min(nextCursor, next.length)));
    setSuggestIdx(0);
    setSuggestDismissed(false);
  };

  // 插入一段粘贴文本：多行或超长折叠成占位符（提交时展开），短单行直接按字符插入
  const insertPastedText = (rawText: string): void => {
    const text = normalizePastedText(rawText);
    if (!text) return;
    let inserted: InputAtom[];
    if (shouldCollapsePaste(text)) {
      pasteIdRef.current += 1;
      inserted = [createPasteAtom(pasteIdRef.current, text)];
    } else {
      inserted = charAtoms(text);
    }
    const next = [...atoms.slice(0, cursor), ...inserted, ...atoms.slice(cursor)];
    setBuffer(next, cursor + inserted.length);
  };

  useInput(
    (input, key) => {
      // bracketed paste：启用 2004 模式后，粘贴内容被 ESC[200~ … ESC[201~ 包裹，
      // 期间到达的数据全部并入粘贴缓冲，结束后整体插入（多行/超长折叠为占位符）
      const step = stepPasteStream(pasteStateRef.current, input, key.ctrl);
      if (step.kind === 'start' || step.kind === 'chunk') return;
      if (step.kind === 'end') {
        insertPastedText(step.text);
        return;
      }
      // SGR 鼠标事件（滚轮/点击）由 App 的滚动处理器消费，不插入输入框
      if (isSgrMouseInput(input)) return;

      const matches = active && !suggestDismissed ? matchSuggestions(displayText, commands) : [];
      const selectedIdx = matches.length > 0 ? Math.min(suggestIdx, matches.length - 1) : -1;

      if (key.ctrl && input === 'c') {
        if (busy) {
          onAbort();
          return;
        }
        if (atoms.length > 0) {
          setBuffer([], 0);
          setHistIdx(-1);
          return;
        }
        onExit();
        return;
      }
      if (key.ctrl && input === 'd') {
        if (atoms.length === 0) onExit();
        return;
      }
      if (key.escape) {
        if (busy) {
          onAbort();
          return;
        }
        if (matches.length > 0) setSuggestDismissed(true);
        return;
      }
      if (key.tab) {
        if (matches.length > 0) {
          const cmd = matches[selectedIdx]!;
          const next = charAtoms(`/${cmd.name} `);
          setBuffer(next, next.length);
          setHistIdx(-1);
          return;
        }
        const completed = complete?.(displayText);
        if (completed !== undefined && completed !== displayText) {
          const next = charAtoms(completed);
          setBuffer(next, next.length);
          setHistIdx(-1);
        }
        return;
      }
      if (key.return) {
        // 行尾反斜杠 + Enter：插入换行而不提交（多行输入）
        const last = atoms[atoms.length - 1];
        if (last && last.kind === 'char' && last.ch === '\\') {
          const next = [...atoms.slice(0, atoms.length - 1), charAtom('\n')];
          setBuffer(next, next.length);
          return;
        }
        if (matches.length > 0) {
          const text = `/${matches[selectedIdx]!.name}`;
          setHistory((prev) => [...prev, text]);
          setHistIdx(-1);
          setBuffer([], 0);
          onSubmit(text);
          return;
        }
        const text = atomsToText(atoms).trim();
        if (!text) return;
        setHistory((prev) => [...prev, text]);
        setHistIdx(-1);
        setBuffer([], 0);
        onSubmit(text);
        return;
      }
      if (key.upArrow) {
        if (matches.length > 0) {
          setSuggestIdx((selectedIdx - 1 + matches.length) % matches.length);
          return;
        }
        if (history.length === 0) return;
        const nextIdx = histIdx === -1 ? history.length - 1 : Math.max(0, histIdx - 1);
        setHistIdx(nextIdx);
        const entry = charAtoms(history[nextIdx] ?? '');
        setBuffer(entry, entry.length);
        return;
      }
      if (key.downArrow) {
        if (matches.length > 0) {
          setSuggestIdx((selectedIdx + 1) % matches.length);
          return;
        }
        if (histIdx === -1) return;
        const nextIdx = histIdx + 1;
        if (nextIdx >= history.length) {
          setHistIdx(-1);
          setBuffer([], 0);
          return;
        }
        setHistIdx(nextIdx);
        const entry = charAtoms(history[nextIdx] ?? '');
        setBuffer(entry, entry.length);
        return;
      }
      if (key.leftArrow) {
        setCursor((c) => Math.max(0, c - 1));
        return;
      }
      if (key.rightArrow) {
        setCursor((c) => Math.min(atoms.length, c + 1));
        return;
      }
      if (key.backspace || key.delete) {
        if (cursor === 0) return;
        // 粘贴占位符作为一个整体删除
        const next = [...atoms.slice(0, cursor - 1), ...atoms.slice(cursor)];
        setBuffer(next, cursor - 1);
        return;
      }
      if (key.ctrl || key.meta) return;
      // 快速输入时“文本 + Enter(\r)”可能合并成一个数据块：插入文本并提交（与逐键输入一致）
      const typedWithReturn = trailingReturnText(input);
      if (typedWithReturn !== undefined) {
        const next = [...atoms.slice(0, cursor), ...charAtoms(typedWithReturn), ...atoms.slice(cursor)];
        const text = atomsToText(next).trim();
        if (text) {
          setHistory((prev) => [...prev, text]);
          setHistIdx(-1);
          setBuffer([], 0);
          onSubmit(text);
        }
        return;
      }
      // 不支持 bracketed paste 的终端：含换行（多行粘贴）或超长的数据块按粘贴处理，不自动提交
      if (/[\r\n]/.test(input) || Array.from(input).length > PASTE_COLLAPSE_CHARS) {
        insertPastedText(input);
        return;
      }
      const inserted = charAtoms(input);
      if (inserted.length === 0) return;
      const next = [...atoms.slice(0, cursor), ...inserted, ...atoms.slice(cursor)];
      setBuffer(next, cursor + inserted.length);
    },
    { isActive: active },
  );

  const border = '─'.repeat(Math.max(1, columns));

  if (!active) {
    return (
      <Box flexDirection="column">
        <Text dimColor>{border}</Text>
        <Box>
          <Text color="cyan" bold>
            ❯{' '}
          </Text>
          <Text dimColor>{atoms.length > 0 ? atomsToDisplay(atoms) : (placeholder ?? '')}</Text>
        </Box>
        <Text dimColor>{border}</Text>
      </Box>
    );
  }

  const before = atomsToDisplay(atoms.slice(0, cursor));
  const cursorAtom = atoms[cursor];
  const atCursor = cursorAtom ? (cursorAtom.kind === 'char' ? cursorAtom.ch : cursorAtom.label) : ' ';
  const after = atomsToDisplay(atoms.slice(cursor + 1));
  const totalSuggestions = suggestions.length;
  const windowSize = Math.min(totalSuggestions, SUGGESTION_MAX);
  const windowStart =
    totalSuggestions > SUGGESTION_MAX
      ? Math.max(0, Math.min(activeIdx - Math.floor(windowSize / 2), totalSuggestions - windowSize))
      : 0;
  const visibleSuggestions = suggestions.slice(windowStart, windowStart + windowSize);
  return (
    <Box flexDirection="column">
      {visibleSuggestions.length > 0 ? (
        <Box flexDirection="column" marginBottom={1}>
          {visibleSuggestions.map((cmd, i) => {
            const selected = windowStart + i === activeIdx;
            return (
              <Text key={cmd.name} wrap="truncate-end" color={selected ? 'cyan' : undefined} bold={selected}>
                {selected ? '❯ ' : '  '}/{cmd.name}
                {cmd.usage ? ` ${cmd.usage}` : ''}
                <Text dimColor> — {cmd.description}</Text>
              </Text>
            );
          })}
          {totalSuggestions > SUGGESTION_MAX ? (
            <Text dimColor wrap="truncate-end">
              {'  '}
              {t('tui.suggestMore', { n: totalSuggestions })}
            </Text>
          ) : null}
        </Box>
      ) : null}
      <Text dimColor>{border}</Text>
      <Box>
        <Text color="cyan" bold>
          ❯{' '}
        </Text>
        <Text>
          {before}
          <Text inverse>{atCursor}</Text>
          {after}
        </Text>
      </Box>
      <Text dimColor>{border}</Text>
    </Box>
  );
}

// ---- 终端行高估算 ----
// Ink 的非全屏渲染会在动态区域末尾附带一个换行，输入区要钉在终端底部，需要按当前
// 终端尺寸为静态记录和动态区域分别算出行数，再在中间填充空白行（spacer）。
const LOGO_LINES = LOGO_ART.split('\n');
const LOGO_WIDTH = Math.max(...LOGO_LINES.map((line) => stringWidth(line)));
const PROMPT_WIDTH = stringWidth('❯ ');

/** 与 Ink Text 自动换行（trim:false, hard:true）一致的行数 */
export function wrapLines(text: string, width: number): number {
  return wrapAnsi(text, Math.max(1, width), { trim: false, hard: true }).split('\n').length;
}

export function inputRows(display: string, columns: number): number {
  return wrapLines(display, columns - PROMPT_WIDTH);
}

function wrapToLines(text: string, width: number): string[] {
  return wrapAnsi(text, Math.max(1, width), { trim: false, hard: true }).split('\n');
}

/**
 * 与 ItemView 渲染结果逐行对应的纯文本（用于文本选区高亮/复制）。
 * 行数与换行规则必须与 ItemView / itemRows 保持一致。
 */
export function itemPlainLines(item: TranscriptItem, columns: number): string[] {
  switch (item.kind) {
    case 'banner': {
      const rightWidth = Math.max(1, columns - LOGO_WIDTH - 2);
      const rightLines = [
        ...wrapToLines(`墨工 Mogong v${item.version}`, rightWidth),
        ...wrapToLines(`${item.provider}/${item.model} · ${item.billing}`, rightWidth),
        ...wrapToLines(item.cwd, rightWidth),
      ];
      const lines = [''];
      const total = Math.max(LOGO_LINES.length, rightLines.length);
      // ItemView 的 flex 行使用 alignItems="center"：右侧文字高于 3 行时 logo 垂直居中（Yoga 半行向上取整）
      const logoOffset = Math.ceil((rightLines.length - LOGO_LINES.length) / 2);
      for (let i = 0; i < total; i++) {
        const logoIdx = i - logoOffset;
        const logoLine = logoIdx >= 0 && logoIdx < LOGO_LINES.length ? LOGO_LINES[logoIdx]! : '';
        const left = `${logoLine.padEnd(LOGO_WIDTH)}  `;
        lines.push(`${left}${rightLines[i] ?? ''}`.trimEnd());
      }
      return lines;
    }
    case 'user':
      return ['', ...wrapToLines(`❯ ${item.text}`, columns)];
    case 'assistant': {
      const lines = [''];
      if (item.thinking) {
        lines.push(...wrapToLines(`✻ ${t('tui.thinking')}${truncate(oneLine(item.thinking), 160)}`, columns));
      }
      if (item.text) lines.push(...wrapToLines(item.text, columns));
      return lines;
    }
    case 'tool': {
      let title = item.description ? `● ${item.description}` : `● ${item.name}(${item.summary})`;
      if (item.durationMs > 0) title += ` · ${formatDuration(item.durationMs)}`;
      if (item.status === 'denied') title += ` · ${t('tui.denied')}`;
      const lines = ['', ...wrapToLines(title, columns)];
      for (const [i, line] of item.preview.entries()) {
        lines.push(...wrapToLines(`${i === 0 ? '  ⎿ ' : '    '}${line}`, columns));
      }
      return lines;
    }
    case 'todos': {
      const lines = [''];
      for (const todo of item.todos) {
        const icon = todo.status === 'completed' ? '☑' : todo.status === 'in_progress' ? '◐' : '☐';
        const active = todo.status === 'in_progress' && todo.activeForm ? `（${todo.activeForm}）` : '';
        lines.push(...wrapToLines(`${icon} ${todo.content}${active}`, columns));
      }
      return lines;
    }
    case 'system': {
      const prefix = item.level === 'error' ? '✖' : item.level === 'warn' ? '⚠' : 'ℹ';
      return ['', ...wrapToLines(`${prefix} ${item.text}`, columns)];
    }
  }
}

export function itemRows(item: TranscriptItem, columns: number): number {
  return itemPlainLines(item, columns).length;
}

export function liveRows(live: LiveState, _spinnerFrame: number, columns: number): number {
  if (!live.tool && !live.thinking && !live.assistantText) return 0;
  let rows = 1;
  if (live.tool) {
    const title = live.tool.description ?? `${live.tool.name}(${live.tool.summary})`;
    rows += wrapLines(`● ${title}`, columns);
    if (live.tool.name === 'Bash' && live.tool.description && live.tool.command) {
      rows += wrapLines(`  ⎿ $ ${live.tool.command}`, columns);
    }
  }
  if (live.thinking) {
    rows += wrapLines(`✻ ${truncate(oneLine(live.thinking), 240)}`, columns);
  }
  if (live.assistantText) rows += wrapLines(live.assistantText, columns);
  return rows;
}

export function approvalRows(state: ApprovalState | null, columns: number): number {
  if (!state) return 0;
  const inner = Math.max(1, columns - 4);
  let rows = 1 + 2; // marginTop + 上下边框
  rows += wrapLines(t('tui.approvalTitle', { tool: state.toolName }), inner);
  rows += wrapLines(state.summary, inner);
  if (state.reason) rows += wrapLines(state.reason, inner);
  rows += wrapLines(t('tui.approvalHint'), inner);
  return rows;
}

export function pickerRows(state: ModelPickerState | null, columns: number): number {
  if (!state) return 0;
  const inner = Math.max(1, columns - 4);
  let rows = 1 + 2; // marginTop + 上下边框
  rows += wrapLines(t('tui.modelPickerTitle'), inner);
  for (const opt of state.options) {
    rows += wrapLines(`  ${modelOptionText(opt)}`, inner);
  }
  rows += wrapLines(t('tui.modelPickerHint'), inner);
  return rows;
}

export function statusRows(_props: StatusBarProps, _columns: number): number {
  // marginTop + 单行（超宽时两端文字截断，不换行）
  return 2;
}
