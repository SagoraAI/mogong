import { useRef } from 'react';
import { createKeybindingResolver, type KeybindingContext, type KeybindingResolver } from '../keybindings/index.js';

export interface UseKeybindingsResult {
  kb: KeybindingResolver;
  /** 根据当前激活的上下文解析按键（如 ['Global','Scroll','Chat']） */
  resolveContexts: (opts: { interactive: boolean; transcript: boolean }) => KeybindingContext[];
}

/** 用户键位解析器（单例缓存于 ref 中） */
export function useKeybindings(): UseKeybindingsResult {
  const kbRef = useRef<KeybindingResolver | null>(null);
  if (!kbRef.current) kbRef.current = createKeybindingResolver();
  const kb = kbRef.current;
  const resolveContexts = ({
    interactive,
    transcript,
  }: {
    interactive: boolean;
    transcript: boolean;
  }): KeybindingContext[] => {
    const transcriptContext: KeybindingContext[] = transcript ? ['Transcript'] : [];
    return interactive
      ? ['Global', 'Scroll', 'Task', ...transcriptContext, 'Chat']
      : ['Global', 'Scroll', 'Task', ...transcriptContext];
  };
  return { kb, resolveContexts };
}
