import { t } from '../../i18n.js';
import { getKeybindings } from './loadUserBindings.js';
import { createKeybindingResolver } from './resolver.js';
import type { KeybindingAction, KeybindingContext } from './types.js';

/** 取某动作当前的快捷键显示文本（用户配置优先） */
export function getShortcutDisplay(action: KeybindingAction, context: KeybindingContext, fallback: string): string {
  const resolver = createKeybindingResolver(getKeybindings());
  return resolver.shortcut(action, context, fallback);
}

/**
 * Ctrl+B 转后台提示（tmux 内需要按两次 ctrl+b）。
 * 默认按当前键位配置的 task:background 绑定显示，也可显式传入快捷键。
 */
export function runInBackgroundHint(shortcut?: string, tmux = Boolean(process.env.TMUX)): string {
  const resolved = shortcut ?? getShortcutDisplay('task:background', 'Task', 'ctrl+b');
  const shown = tmux && resolved === 'ctrl+b' ? 'ctrl+b ctrl+b (twice)' : resolved;
  return `(${shown} to run in background)`;
}

/** 展开提示 `(ctrl+o 展开)`：按当前键位配置动态生成（app:toggleTranscript） */
export function expandHint(shortcut?: string): string {
  const resolved = shortcut ?? getShortcutDisplay('app:toggleTranscript', 'Global', 'ctrl+o');
  return t('tui.expandHintFormat', { shortcut: resolved });
}
