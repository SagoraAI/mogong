import { Box, Text, useInput } from 'ink';
import { useLayoutEffect, useRef } from 'react';
import { t } from '../../../i18n.js';
import { readClipboardText } from '../../../utils/clipboard.js';
import { isSgrMouseInput, parseSgrMouse } from '../../ink/scrollBox.js';
import { createKeybindingResolver, type KeybindingContext, type KeybindingResolver } from '../../keybindings/index.js';
import { inputRows } from '../../layout.js';
import type { SlashCommandHint } from '../../types/message.js';
import {
  atomsToDisplay,
  atomsToText,
  charAtom,
  charAtoms,
  type InputAtom,
  normalizePastedText,
  PASTE_COLLAPSE_CHARS,
  trailingReturnText,
} from './inputBuffer.js';
import { PromptInputFooter } from './PromptInputFooter.js';
import { matchSuggestions, suggestionRows } from './PromptInputFooterSuggestions.js';
import { useHistorySearch } from './useHistorySearch.js';
import { useInputHistory } from './useInputHistory.js';
import { usePromptInputBuffer } from './usePromptInputBuffer.js';
import { usePromptInputPlaceholder } from './usePromptInputPlaceholder.js';
import { usePromptPaste } from './usePromptPaste.js';
import { usePromptSuggestions } from './usePromptSuggestions.js';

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
  /** 有选区时按 Ctrl+C 复制选区并返回 true（不再清空输入/退出） */
  onCopySelection?: () => boolean;
  /** 右键回调：有选区时由 App 复制选区并返回 true；返回 false 时输入框执行右键粘贴剪贴板文本 */
  onRightClick?: () => boolean;
  /** 提示消息（如剪贴板为空） */
  onNotice?: (text: string) => void;
  /** 当前处于明细/transcript 视图（Esc/q 退出，Ctrl+E 切换显示全部） */
  transcriptMode?: boolean;
  /** 退出 transcript/明细视图 */
  onExitTranscript?: () => void;
  /** 当前有文本选区（Esc 优先清除选区） */
  selectionActive?: boolean;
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
  onCopySelection,
  onRightClick,
  onNotice,
  transcriptMode = false,
  onExitTranscript,
  selectionActive = false,
}: InputBoxProps) {
  const buffer = usePromptInputBuffer();
  const { atoms, cursor, displayText } = buffer;
  const history = useInputHistory();
  const historySearch = useHistorySearch({ history: history.history, columns });
  const hs = historySearch.state;
  const suggestions = usePromptSuggestions({ displayText, commands, enabled: active && hs === null });
  const paste = usePromptPaste();
  const kbRef = useRef<KeybindingResolver | null>(null);
  if (!kbRef.current) kbRef.current = createKeybindingResolver();
  const kb = kbRef.current;

  const searchMatchEntry = historySearch.matchEntry;
  const searchHeader = historySearch.header;
  const searchRows = historySearch.rows;
  const display = usePromptInputPlaceholder({
    displayText,
    hasAtoms: atoms.length > 0,
    placeholder,
    searchText: hs ? (searchMatchEntry ?? displayText) : undefined,
  });
  const inactiveDisplay = usePromptInputPlaceholder({
    displayText,
    hasAtoms: atoms.length > 0,
    placeholder,
  });
  // 输入框上下两条横线（边框）占 2 行
  const rows = inputRows(display, columns) + suggestionRows(suggestions.matches) + searchRows + 2;
  useLayoutEffect(() => {
    onRowsChange?.(rows);
  }, [rows, onRowsChange]);

  const setBuffer = (next: InputAtom[], nextCursor: number): void => {
    const nextText = atomsToDisplay(next);
    const nextDisplay = nextText.length > 0 ? nextText : (placeholder ?? '');
    const nextSuggestions = active ? matchSuggestions(nextText, commands) : [];
    // 同步通知父组件输入框高度（含命令提示与边框），让 spacer 在同一帧更新，避免终端滚屏
    onRowsChange?.(inputRows(nextDisplay, columns) + suggestionRows(nextSuggestions) + 2);
    buffer.setBuffer(next, nextCursor);
    suggestions.reset();
  };

  // 插入一段粘贴文本：多行或超长折叠成占位符（提交时展开），短单行直接按字符插入
  const insertPastedText = (rawText: string): void => {
    const inserted = paste.createAtoms(rawText);
    if (!inserted) return;
    const next = [...atoms.slice(0, cursor), ...inserted, ...atoms.slice(cursor)];
    setBuffer(next, cursor + inserted.length);
  };

  useInput(
    (input, key) => {
      // bracketed paste：启用 2004 模式后，粘贴内容被 ESC[200~ … ESC[201~ 包裹，
      // 期间到达的数据全部并入粘贴缓冲，结束后整体插入（多行/超长折叠为占位符）
      const step = paste.step(input, key.ctrl);
      if (step.kind === 'start' || step.kind === 'chunk') return;
      if (step.kind === 'end') {
        if (hs) {
          const text = normalizePastedText(step.text);
          if (text) historySearch.appendQuery(text.replace(/[\r\n]+/g, ' '));
        } else {
          insertPastedText(step.text);
        }
        return;
      }
      // SGR 鼠标事件（滚轮/点击）由 App 的滚动处理器消费，不插入输入框
      if (isSgrMouseInput(input)) {
        // 右键：有选区时由 App 复制选区；无选区时粘贴剪贴板文本（类似终端右键粘贴）
        if (parseSgrMouse(input)?.rightPress) {
          if (!onRightClick?.()) {
            const clipText = readClipboardText();
            if (clipText) insertPastedText(clipText);
            else onNotice?.(t('tui.clipboardEmpty'));
          }
        }
        return;
      }
      // 忙碌时输入框失活，但仍允许 Esc / Ctrl+C 中断
      if (!active) {
        if (busy) {
          if (key.escape) {
            onAbort();
            return;
          }
          if (key.ctrl && input === 'c') {
            if (onCopySelection?.()) return;
            onAbort();
          }
        }
        return;
      }

      const contexts: KeybindingContext[] = hs
        ? ['HistorySearch', 'Global']
        : transcriptMode
          ? ['Chat', 'Transcript', 'Global']
          : ['Chat', 'Global'];
      const resolved = kb.resolve(input, key, contexts);
      const action = resolved.type === 'match' ? resolved.action : undefined;

      // ---- Ctrl+R 历史搜索模式 ----
      if (hs) {
        if (action === 'historySearch:cancel' || (key.ctrl && input === 'c')) {
          setBuffer(hs.savedAtoms, hs.savedCursor);
          historySearch.close();
          return;
        }
        if (action === 'historySearch:accept' || key.escape || key.tab) {
          historySearch.close();
          if (searchMatchEntry !== undefined) {
            setBuffer(charAtoms(searchMatchEntry), searchMatchEntry.length);
            history.resetIndex();
          } else {
            setBuffer(hs.savedAtoms, hs.savedCursor);
          }
          return;
        }
        if (action === 'historySearch:execute' || key.return) {
          if (searchMatchEntry !== undefined) {
            const text = searchMatchEntry;
            historySearch.close();
            setBuffer([], 0);
            history.record(text, { dedupeLast: true });
            onSubmit(text);
          }
          return;
        }
        if (action === 'historySearch:next' || (resolved.type === 'none' && key.ctrl && input === 'r')) {
          historySearch.nextMatch();
          return;
        }
        if (key.backspace || key.delete) {
          historySearch.backspaceQuery();
          return;
        }
        if (key.ctrl || key.meta) return;
        if (input.length > 0) {
          historySearch.appendQuery(input.replace(/[\r\n]+/g, ' '));
        }
        return;
      }

      // ---- 普通输入模式 ----
      const matches = suggestions.matches;
      const selectedIdx = suggestions.activeIdx;

      // Ctrl+R：打开历史搜索（保留当前输入，取消时恢复）
      if (action === 'history:search' || (resolved.type === 'none' && key.ctrl && input === 'r')) {
        if (history.history.length > 0) {
          historySearch.open(atoms, cursor);
          suggestions.clearDismissed();
        }
        return;
      }
      if (key.ctrl && input === 'c') {
        if (key.shift) return; // Ctrl+Shift+C 交给 App 的 selection:copy
        // 有选区时 Ctrl+C 复制选区，不清空输入也不退出
        if (onCopySelection?.()) return;
        if (busy) {
          onAbort();
          return;
        }
        if (atoms.length > 0) {
          setBuffer([], 0);
          history.resetIndex();
          return;
        }
        onExit();
        return;
      }
      if (key.ctrl && input === 'd') {
        if (atoms.length === 0) onExit();
        return;
      }
      if (key.ctrl && input === 'v') {
        // Ctrl+V 读取系统剪贴板文本并粘贴（多行/超长折叠为占位符）
        const clipText = readClipboardText();
        if (clipText) insertPastedText(clipText);
        else onNotice?.(t('tui.clipboardEmpty'));
        return;
      }
      if (key.escape || action === 'chat:cancel') {
        if (busy) {
          onAbort();
          return;
        }
        if (transcriptMode) {
          if (!selectionActive) onExitTranscript?.();
          return;
        }
        if (matches.length > 0) suggestions.dismiss();
        return;
      }
      // 明细/transcript 模式下输入为空时按 q 退出（Transcript 上下文 transcript:exit）
      if (transcriptMode && atoms.length === 0 && action === 'transcript:exit') {
        onExitTranscript?.();
        return;
      }
      if (key.tab && key.shift) return; // Shift+Tab 交给 App 的 chat:cycleMode
      if (key.tab) {
        if (matches.length > 0) {
          const cmd = matches[selectedIdx]!;
          const next = charAtoms(`/${cmd.name} `);
          setBuffer(next, next.length);
          history.resetIndex();
          return;
        }
        const completed = complete?.(displayText);
        if (completed !== undefined && completed !== displayText) {
          const next = charAtoms(completed);
          setBuffer(next, next.length);
          history.resetIndex();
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
          history.record(text);
          setBuffer([], 0);
          onSubmit(text);
          return;
        }
        const text = atomsToText(atoms).trim();
        if (!text) return;
        history.record(text);
        setBuffer([], 0);
        onSubmit(text);
        return;
      }
      if (key.upArrow) {
        if (matches.length > 0) {
          suggestions.move(-1);
          return;
        }
        const entry = history.previous();
        if (entry !== null) {
          const next = charAtoms(entry);
          setBuffer(next, next.length);
        }
        return;
      }
      if (key.downArrow) {
        if (matches.length > 0) {
          suggestions.move(1);
          return;
        }
        const nextEntry = history.next();
        if (nextEntry === null) return;
        if (nextEntry.kind === 'empty') {
          setBuffer([], 0);
          return;
        }
        const next = charAtoms(nextEntry.text);
        setBuffer(next, next.length);
        return;
      }
      if (key.leftArrow) {
        buffer.setCursor((c) => Math.max(0, c - 1));
        return;
      }
      if (key.rightArrow) {
        buffer.setCursor((c) => Math.min(atoms.length, c + 1));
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
          history.record(text);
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
    { isActive: active || busy },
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
          <Text dimColor>{inactiveDisplay}</Text>
        </Box>
        <Text dimColor>{border}</Text>
      </Box>
    );
  }

  const before = atomsToDisplay(atoms.slice(0, cursor));
  const cursorAtom = atoms[cursor];
  const atCursor = cursorAtom ? (cursorAtom.kind === 'char' ? cursorAtom.ch : cursorAtom.label) : ' ';
  const after = atomsToDisplay(atoms.slice(cursor + 1));
  return (
    <Box flexDirection="column">
      <PromptInputFooter
        historySearch={hs ? { header: searchHeader, hasMatch: searchMatchEntry !== undefined } : null}
        suggestions={suggestions.matches}
        activeIdx={suggestions.activeIdx}
      />
      <Text dimColor>{border}</Text>
      <Box>
        <Text color="cyan" bold>
          ❯{' '}
        </Text>
        {hs ? (
          <Text color={searchMatchEntry ? 'cyan' : undefined} dimColor={!searchMatchEntry}>
            {searchMatchEntry ?? displayText}
          </Text>
        ) : (
          <Text>
            {before}
            <Text inverse>{atCursor}</Text>
            {after}
          </Text>
        )}
      </Box>
      <Text dimColor>{border}</Text>
    </Box>
  );
}

/** PromptInput 是 InputBox 的同义导出 */
export const PromptInput = InputBox;
