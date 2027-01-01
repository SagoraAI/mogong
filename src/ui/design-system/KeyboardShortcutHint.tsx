import { Text } from 'ink';
import type { KeybindingAction, KeybindingContext } from '../keybindings/index.js';
import { useShortcutDisplay } from '../keybindings/index.js';

export interface KeyboardShortcutHintProps {
  action: KeybindingAction;
  context: KeybindingContext;
  /** 未配置用户键位时的默认快捷键（与 resolver.shortcut 的 fallback 一致） */
  fallback: string;
  /** 自定义文本渲染；默认 `(<shortcut>)` */
  format?: (shortcut: string) => string;
  color?: string;
}

/** 读取当前键位配置并展示快捷键提示 */
export function KeyboardShortcutHint({
  action,
  context,
  fallback,
  format = (shortcut) => `(${shortcut})`,
  color,
}: KeyboardShortcutHintProps) {
  const resolveShortcut = useShortcutDisplay();
  const shortcut = resolveShortcut(action, context, fallback);
  return (
    <Text dimColor color={color} wrap="truncate-end">
      {format(shortcut)}
    </Text>
  );
}
