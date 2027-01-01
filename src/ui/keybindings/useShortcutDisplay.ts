import { useMemo } from 'react';
import { getKeybindings } from './loadUserBindings.js';
import { createKeybindingResolver } from './resolver.js';
import type { KeybindingAction, KeybindingContext } from './types.js';

/** React hook：返回按当前键位配置解析快捷键显示文本的函数 */
export function useShortcutDisplay(): (
  action: KeybindingAction,
  context: KeybindingContext,
  fallback: string,
) => string {
  return useMemo(() => {
    const resolver = createKeybindingResolver(getKeybindings());
    return (action, context, fallback) => resolver.shortcut(action, context, fallback);
  }, []);
}
