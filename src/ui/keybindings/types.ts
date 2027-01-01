export const KEYBINDING_CONTEXTS = [
  'Global',
  'Chat',
  'Scroll',
  'Task',
  'Transcript',
  'HistorySearch',
  'Confirmation',
] as const;
export type KeybindingContext = (typeof KEYBINDING_CONTEXTS)[number];

export const KEYBINDING_ACTIONS = [
  'app:interrupt',
  'app:exit',
  'app:redraw',
  'app:toggleTodos',
  'app:toggleTranscript',
  'history:search',
  'history:previous',
  'history:next',
  'chat:cancel',
  'chat:cycleMode',
  'chat:modelPicker',
  'chat:submit',
  'chat:newline',
  'scroll:pageUp',
  'scroll:pageDown',
  'scroll:top',
  'scroll:bottom',
  'task:background',
  'selection:copy',
  'transcript:toggleShowAll',
  'transcript:exit',
  'historySearch:next',
  'historySearch:accept',
  'historySearch:cancel',
  'historySearch:execute',
] as const;
export type KeybindingAction = (typeof KEYBINDING_ACTIONS)[number];

export interface ParsedKeystroke {
  key: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
  super: boolean;
}

export type Chord = ParsedKeystroke[];

export interface KeybindingBlock {
  context: KeybindingContext;
  bindings: Record<string, string | null>;
}

export interface ParsedBinding {
  chord: Chord;
  action: KeybindingAction | null;
  context: KeybindingContext;
}

export type KeybindingWarningType = 'parse_error' | 'invalid_context' | 'invalid_action' | 'reserved' | 'duplicate';

export interface KeybindingWarning {
  type: KeybindingWarningType;
  severity: 'error' | 'warning';
  message: string;
}

export interface KeybindingsLoadResult {
  bindings: ParsedBinding[];
  warnings: KeybindingWarning[];
}

export type ResolveResult =
  | { type: 'match'; action: KeybindingAction }
  | { type: 'none' }
  | { type: 'unbound' }
  | { type: 'chord_started'; pending: ParsedKeystroke[] }
  | { type: 'chord_cancelled' };
