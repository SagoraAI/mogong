import { useState } from 'react';
import { atomsToDisplay, type InputAtom } from './inputBuffer.js';

export interface UsePromptInputBufferResult {
  atoms: InputAtom[];
  cursor: number;
  displayText: string;
  setCursor: React.Dispatch<React.SetStateAction<number>>;
  setBuffer: (next: InputAtom[], nextCursor: number) => void;
  /** 在当前光标处插入 atoms，并把光标移到插入内容之后 */
  insertAtCursor: (inserted: InputAtom[]) => void;
  /** 删除光标前一个 atom（粘贴占位符作为整体删除） */
  backspace: () => void;
}

/** PromptInput 的 atom 文本缓冲与光标状态（字符 / 粘贴占位符） */
export function usePromptInputBuffer(): UsePromptInputBufferResult {
  const [atoms, setAtoms] = useState<InputAtom[]>([]);
  const [cursor, setCursor] = useState(0);
  const displayText = atomsToDisplay(atoms);

  const setBuffer = (next: InputAtom[], nextCursor: number): void => {
    setAtoms(next);
    setCursor(Math.max(0, Math.min(nextCursor, next.length)));
  };

  const insertAtCursor = (inserted: InputAtom[]): void => {
    const next = [...atoms.slice(0, cursor), ...inserted, ...atoms.slice(cursor)];
    setBuffer(next, cursor + inserted.length);
  };

  const backspace = (): void => {
    if (cursor === 0) return;
    const next = [...atoms.slice(0, cursor - 1), ...atoms.slice(cursor)];
    setBuffer(next, cursor - 1);
  };

  return { atoms, cursor, displayText, setCursor, setBuffer, insertAtCursor, backspace };
}
