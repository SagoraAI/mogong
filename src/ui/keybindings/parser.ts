import type { Chord, KeybindingAction, KeybindingBlock, ParsedBinding, ParsedKeystroke } from './types.js';

export function parseKeystroke(input: string): ParsedKeystroke {
  const keystroke: ParsedKeystroke = { key: '', ctrl: false, alt: false, shift: false, meta: false, super: false };
  for (const part of input.split('+')) {
    const lower = part.trim().toLowerCase();
    switch (lower) {
      case '':
        break;
      case 'ctrl':
      case 'control':
        keystroke.ctrl = true;
        break;
      case 'alt':
      case 'opt':
      case 'option':
        keystroke.alt = true;
        break;
      case 'shift':
        keystroke.shift = true;
        break;
      case 'meta':
        keystroke.meta = true;
        break;
      case 'cmd':
      case 'command':
      case 'super':
      case 'win':
        keystroke.super = true;
        break;
      case 'esc':
        keystroke.key = 'escape';
        break;
      case 'return':
        keystroke.key = 'enter';
        break;
      case 'space':
        keystroke.key = ' ';
        break;
      case '↑':
        keystroke.key = 'up';
        break;
      case '↓':
        keystroke.key = 'down';
        break;
      case '←':
        keystroke.key = 'left';
        break;
      case '→':
        keystroke.key = 'right';
        break;
      case 'pgup':
        keystroke.key = 'pageup';
        break;
      case 'pgdn':
        keystroke.key = 'pagedown';
        break;
      default:
        keystroke.key = lower;
        break;
    }
  }
  return keystroke;
}

export function parseChord(input: string): Chord {
  if (input === ' ') return [parseKeystroke('space')];
  return input
    .trim()
    .split(/\s+/)
    .filter((s) => s.length > 0)
    .map(parseKeystroke);
}

function keyToDisplayName(key: string): string {
  switch (key) {
    case 'escape':
      return 'Esc';
    case ' ':
      return 'Space';
    case 'enter':
      return 'Enter';
    case 'up':
      return '↑';
    case 'down':
      return '↓';
    case 'left':
      return '←';
    case 'right':
      return '→';
    case 'pageup':
      return 'PageUp';
    case 'pagedown':
      return 'PageDown';
    default:
      return key;
  }
}

export function keystrokeToDisplayString(ks: ParsedKeystroke): string {
  const parts: string[] = [];
  if (ks.ctrl) parts.push('ctrl');
  if (ks.alt || ks.meta) parts.push('alt');
  if (ks.shift) parts.push('shift');
  if (ks.super) parts.push('cmd');
  parts.push(keyToDisplayName(ks.key));
  return parts.join('+');
}

export function chordToDisplayString(chord: Chord): string {
  return chord.map(keystrokeToDisplayString).join(' ');
}

export function keystrokesEqual(a: ParsedKeystroke, b: ParsedKeystroke): boolean {
  return (
    a.key === b.key &&
    a.ctrl === b.ctrl &&
    a.shift === b.shift &&
    (a.alt || a.meta) === (b.alt || b.meta) &&
    a.super === b.super
  );
}

export function parseBindings(blocks: readonly KeybindingBlock[]): ParsedBinding[] {
  const out: ParsedBinding[] = [];
  for (const block of blocks) {
    for (const [key, action] of Object.entries(block.bindings)) {
      out.push({
        chord: parseChord(key),
        action: action === null ? null : (action as KeybindingAction),
        context: block.context,
      });
    }
  }
  return out;
}
