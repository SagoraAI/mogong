import { useRef } from 'react';
import { charAtoms, type InputAtom } from './inputBuffer.js';
import {
  createPasteAtom,
  normalizePastedText,
  type PasteStreamState,
  type PasteStreamStep,
  shouldCollapsePaste,
  stepPasteStream,
} from './inputPaste.js';

export interface UsePromptPasteResult {
  /** bracketed paste 状态机步进 */
  step: (input: string, ctrl: boolean) => PasteStreamStep;
  /** 把粘贴文本转换为 atoms：多行/超长折叠为占位符，短单行按字符插入；空文本返回 null */
  createAtoms: (rawText: string) => InputAtom[] | null;
}

/** 粘贴占位符与 bracketed paste 流状态 */
export function usePromptPaste(): UsePromptPasteResult {
  const pasteStateRef = useRef<PasteStreamState>({ active: false, buffer: '' });
  const pasteIdRef = useRef(0);

  const step = (input: string, ctrl: boolean): PasteStreamStep => stepPasteStream(pasteStateRef.current, input, ctrl);

  const createAtoms = (rawText: string): InputAtom[] | null => {
    const text = normalizePastedText(rawText);
    if (!text) return null;
    if (shouldCollapsePaste(text)) {
      pasteIdRef.current += 1;
      return [createPasteAtom(pasteIdRef.current, text)];
    }
    return charAtoms(text);
  };

  return { step, createAtoms };
}
