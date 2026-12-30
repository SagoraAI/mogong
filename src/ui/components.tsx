import { Box, Text, useInput } from 'ink';
import { useState } from 'react';
import { t } from '../i18n.js';
import type { TodoItem } from '../tools/types.js';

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
      status: 'done' | 'error' | 'denied';
      preview: string[];
      durationMs: number;
    }
  | { id: number; kind: 'todos'; todos: TodoItem[] }
  | { id: number; kind: 'system'; level: 'info' | 'warn' | 'error'; text: string };

export interface LiveState {
  assistantText: string;
  thinking: string;
  tool: { name: string; summary: string } | null;
}

export const EMPTY_LIVE: LiveState = { assistantText: '', thinking: '', tool: null };

export interface ApprovalState {
  toolName: string;
  summary: string;
  reason?: string;
}

export function ItemView({ item }: { item: TranscriptItem }) {
  switch (item.kind) {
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
            <Text bold>{item.name}</Text>
            <Text>
              (<Text dimColor>{item.summary}</Text>)
            </Text>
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

export function LiveView({ live, spinnerFrame }: { live: LiveState; spinnerFrame: number }) {
  if (!live.tool && !live.thinking && !live.assistantText) return null;
  return (
    <Box flexDirection="column" marginTop={1}>
      {live.tool ? (
        <Text>
          <Text color="yellow">{SPINNER[spinnerFrame % SPINNER.length]}</Text> <Text bold>{live.tool.name}</Text>(
          <Text dimColor>{live.tool.summary}</Text>)
        </Text>
      ) : null}
      {live.thinking ? <Text dimColor>✻ {truncate(oneLine(live.thinking), 240)}</Text> : null}
      {live.assistantText ? <Text>{live.assistantText}</Text> : null}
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
}

export function StatusBar(props: StatusBarProps) {
  const pct = Math.round(Math.max(0, Math.min(1, props.contextRatio)) * 100);
  return (
    <Box justifyContent="space-between" width="100%" marginTop={1}>
      <Text dimColor>
        ✻ mogong v{props.version} · {props.provider}/{props.model} · {props.mode}
      </Text>
      <Text dimColor>
        {props.busy ? `${SPINNER[props.spinnerFrame % SPINNER.length]} ${t('tui.runningStatus')} · ` : ''}↑
        {formatTokens(props.inputTokens)} ↓{formatTokens(props.outputTokens)} · ctx {pct}% · {props.sessionId}
      </Text>
    </Box>
  );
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
}

export function InputBox({ active, busy, onSubmit, onAbort, onExit, complete, placeholder }: InputBoxProps) {
  const [value, setValue] = useState('');
  const [cursor, setCursor] = useState(0);
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  const chars = Array.from(value);

  const setBuffer = (next: string[], nextCursor: number): void => {
    setValue(next.join(''));
    setCursor(Math.max(0, Math.min(nextCursor, next.length)));
  };

  useInput(
    (input, key) => {
      if (key.ctrl && input === 'c') {
        if (busy) {
          onAbort();
          return;
        }
        if (chars.length > 0) {
          setBuffer([], 0);
          setHistIdx(-1);
          return;
        }
        onExit();
        return;
      }
      if (key.ctrl && input === 'd') {
        if (chars.length === 0) onExit();
        return;
      }
      if (key.escape) {
        if (busy) onAbort();
        return;
      }
      if (key.tab) {
        const completed = complete?.(chars.join(''));
        if (completed !== undefined && completed !== chars.join('')) {
          const next = Array.from(completed);
          setBuffer(next, next.length);
          setHistIdx(-1);
        }
        return;
      }
      if (key.return) {
        // 行尾反斜杠 + Enter：插入换行而不提交（多行输入）
        if (chars.length > 0 && chars[chars.length - 1] === '\\') {
          const next = [...chars.slice(0, chars.length - 1), '\n'];
          setBuffer(next, next.length);
          return;
        }
        const text = chars.join('').trim();
        if (!text) return;
        setHistory((prev) => [...prev, text]);
        setHistIdx(-1);
        setBuffer([], 0);
        onSubmit(text);
        return;
      }
      if (key.upArrow) {
        if (history.length === 0) return;
        const nextIdx = histIdx === -1 ? history.length - 1 : Math.max(0, histIdx - 1);
        setHistIdx(nextIdx);
        const entry = Array.from(history[nextIdx] ?? '');
        setBuffer(entry, entry.length);
        return;
      }
      if (key.downArrow) {
        if (histIdx === -1) return;
        const nextIdx = histIdx + 1;
        if (nextIdx >= history.length) {
          setHistIdx(-1);
          setBuffer([], 0);
          return;
        }
        setHistIdx(nextIdx);
        const entry = Array.from(history[nextIdx] ?? '');
        setBuffer(entry, entry.length);
        return;
      }
      if (key.leftArrow) {
        setCursor((c) => Math.max(0, c - 1));
        return;
      }
      if (key.rightArrow) {
        setCursor((c) => Math.min(chars.length, c + 1));
        return;
      }
      if (key.backspace || key.delete) {
        if (cursor === 0) return;
        const next = [...chars.slice(0, cursor - 1), ...chars.slice(cursor)];
        setBuffer(next, cursor - 1);
        return;
      }
      if (key.ctrl || key.meta) return;
      // 终端可能把“粘贴文本 + 回车”合并成一个数据块发来：内嵌 \r / \n 时按提交处理
      const newlineIdx = input.search(/[\r\n]/);
      if (newlineIdx !== -1) {
        const beforeInsert = Array.from(input.slice(0, newlineIdx).replace(/[\r\n]+/g, ' '));
        const merged = [...chars.slice(0, cursor), ...beforeInsert, ...chars.slice(cursor)];
        const text = merged.join('').trim();
        if (text) {
          setHistory((prev) => [...prev, text]);
          setHistIdx(-1);
          setBuffer([], 0);
          onSubmit(text);
        }
        return;
      }
      const inserted = Array.from(input);
      if (inserted.length === 0) return;
      const next = [...chars.slice(0, cursor), ...inserted, ...chars.slice(cursor)];
      setBuffer(next, cursor + inserted.length);
    },
    { isActive: active },
  );

  if (!active) {
    return (
      <Box>
        <Text color="cyan" bold>
          ❯{' '}
        </Text>
        <Text dimColor>{chars.length > 0 ? chars.join('') : (placeholder ?? '')}</Text>
      </Box>
    );
  }

  const before = chars.slice(0, cursor).join('');
  const atCursor = chars[cursor] ?? ' ';
  const after = chars.slice(cursor + 1).join('');
  return (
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
  );
}
