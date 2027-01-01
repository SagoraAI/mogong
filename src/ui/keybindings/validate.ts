import { parseChord } from './parser.js';
import {
  KEYBINDING_ACTIONS,
  KEYBINDING_CONTEXTS,
  type KeybindingAction,
  type KeybindingContext,
  type KeybindingWarning,
  type ParsedBinding,
} from './types.js';

const ACTION_SET = new Set<string>(KEYBINDING_ACTIONS);
const CONTEXT_SET = new Set<string>(KEYBINDING_CONTEXTS);

const RESERVED_CHORDS = new Set(['ctrl+c', 'ctrl+d']);
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function validateUserBlock(block: unknown, index: number, warnings: KeybindingWarning[]): ParsedBinding[] {
  const out: ParsedBinding[] = [];
  if (!isRecord(block)) {
    warnings.push({
      type: 'parse_error',
      severity: 'error',
      message: `Keybinding block ${index + 1} is not an object`,
    });
    return out;
  }
  const rawContext = typeof block.context === 'string' ? block.context : 'Global';
  if (!CONTEXT_SET.has(rawContext)) {
    warnings.push({
      type: 'invalid_context',
      severity: 'error',
      message: `Unknown keybinding context "${rawContext}" in block ${index + 1} (valid: ${KEYBINDING_CONTEXTS.join(', ')})`,
    });
    return out;
  }
  const context = rawContext as KeybindingContext;
  if (!isRecord(block.bindings)) {
    warnings.push({
      type: 'parse_error',
      severity: 'error',
      message: `Keybinding block ${index + 1} missing "bindings" object`,
    });
    return out;
  }
  for (const [key, rawAction] of Object.entries(block.bindings)) {
    const chordText = key.trim().toLowerCase().replace(/\s+/g, ' ');
    if (RESERVED_CHORDS.has(chordText)) {
      warnings.push({
        type: 'reserved',
        severity: 'warning',
        message: `"${key}" is reserved and cannot be rebound`,
      });
      continue;
    }
    const chord = parseChord(key);
    if (chord.length === 0 || chord.some((ks) => !ks.key)) {
      warnings.push({ type: 'parse_error', severity: 'error', message: `Could not parse keystroke "${key}"` });
      continue;
    }
    if (rawAction === null) {
      out.push({ chord, action: null, context });
      continue;
    }
    if (typeof rawAction !== 'string' || !ACTION_SET.has(rawAction)) {
      warnings.push({
        type: 'invalid_action',
        severity: 'error',
        message: `Unknown keybinding action "${String(rawAction)}" for "${key}"`,
      });
      continue;
    }
    out.push({ chord, action: rawAction as KeybindingAction, context });
  }
  return out;
}
