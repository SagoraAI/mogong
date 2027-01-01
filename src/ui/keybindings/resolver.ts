import type { Key } from 'ink';
import { getKeybindings } from './loadUserBindings.js';
import { chordToDisplayString, keystrokesEqual } from './parser.js';
import type {
  KeybindingAction,
  KeybindingContext,
  KeybindingsLoadResult,
  ParsedBinding,
  ParsedKeystroke,
  ResolveResult,
} from './types.js';

function keyNameFromInk(input: string, key: Key): string | null {
  if (key.escape) return 'escape';
  if (key.return) return 'enter';
  if (key.tab) return 'tab';
  if (key.backspace) return 'backspace';
  if (key.delete) return 'delete';
  if (key.upArrow) return 'up';
  if (key.downArrow) return 'down';
  if (key.leftArrow) return 'left';
  if (key.rightArrow) return 'right';
  if (key.pageUp) return 'pageup';
  if (key.pageDown) return 'pagedown';
  if (key.home) return 'home';
  if (key.end) return 'end';
  if (input === ' ') return ' ';
  if (input.length === 1) return input.toLowerCase();
  return null;
}

function buildKeystroke(input: string, key: Key): ParsedKeystroke | null {
  const name = keyNameFromInk(input, key);
  if (name === null) return null;
  const effectiveMeta = key.escape ? false : Boolean(key.meta);
  return {
    key: name,
    ctrl: Boolean(key.ctrl),
    alt: effectiveMeta,
    shift: Boolean(key.shift),
    meta: effectiveMeta,
    super: Boolean(key.super),
  };
}

export class KeybindingResolver {
  private pending: ParsedKeystroke[] = [];

  constructor(private readonly bindings: readonly ParsedBinding[]) {}

  reset(): void {
    this.pending = [];
  }

  resolve(input: string, key: Key, activeContexts: readonly KeybindingContext[]): ResolveResult {
    const ks = buildKeystroke(input, key);
    if (!ks) {
      this.pending = [];
      return { type: 'none' };
    }
    const chord = [...this.pending, ks];
    const ctxSet = new Set(activeContexts);
    let exact: ParsedBinding | undefined;
    for (const binding of this.bindings) {
      if (!ctxSet.has(binding.context)) continue;
      if (binding.chord.length !== chord.length) continue;
      if (chord.every((k, i) => keystrokesEqual(k, binding.chord[i]!))) exact = binding;
    }
    if (exact) {
      this.pending = [];
      return exact.action === null ? { type: 'unbound' } : { type: 'match', action: exact.action };
    }
    const hasPrefix = this.bindings.some(
      (binding) =>
        ctxSet.has(binding.context) &&
        binding.chord.length > chord.length &&
        chord.every((k, i) => keystrokesEqual(k, binding.chord[i]!)),
    );
    if (hasPrefix) {
      this.pending = chord;
      return { type: 'chord_started', pending: chord };
    }
    if (this.pending.length > 0) {
      this.pending = [];
      return { type: 'chord_cancelled' };
    }
    return { type: 'none' };
  }

  /** 动作当前的快捷键显示文本（用户覆盖优先），找不到时返回 fallback */
  shortcut(action: KeybindingAction, context: KeybindingContext, fallback: string): string {
    let found: ParsedBinding | undefined;
    for (const binding of this.bindings) {
      if (binding.action === action && binding.context === context) found = binding;
    }
    return found ? chordToDisplayString(found.chord) : fallback;
  }
}

export function createKeybindingResolver(result: KeybindingsLoadResult = getKeybindings()): KeybindingResolver {
  return new KeybindingResolver(result.bindings);
}
