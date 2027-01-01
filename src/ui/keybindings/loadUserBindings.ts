import fs from 'node:fs';
import path from 'node:path';
import { mogongHome } from '../../config/settings.js';
import { errorMessage } from '../../core/errors.js';
import { DEFAULT_BINDINGS } from './defaultBindings.js';
import { parseBindings } from './parser.js';
import type { KeybindingsLoadResult, KeybindingWarning } from './types.js';
import { validateUserBlock } from './validate.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function getKeybindingsPath(): string {
  return path.join(mogongHome(), 'keybindings.json');
}

export function loadKeybindings(filePath: string = getKeybindingsPath()): KeybindingsLoadResult {
  const bindings = parseBindings(DEFAULT_BINDINGS);
  const warnings: KeybindingWarning[] = [];
  let raw: unknown;
  try {
    if (!fs.existsSync(filePath)) return { bindings, warnings };
    raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    warnings.push({
      type: 'parse_error',
      severity: 'error',
      message: `Cannot load keybindings from ${filePath}: ${errorMessage(err)}`,
    });
    return { bindings, warnings };
  }
  let blocks: unknown[];
  if (Array.isArray(raw)) {
    blocks = raw;
  } else if (isRecord(raw) && isRecord(raw.bindings)) {
    blocks = [raw];
  } else {
    warnings.push({
      type: 'parse_error',
      severity: 'error',
      message: `Keybindings file ${filePath} must be an array of { context, bindings } blocks`,
    });
    return { bindings, warnings };
  }
  for (let i = 0; i < blocks.length; i++) {
    bindings.push(...validateUserBlock(blocks[i], i, warnings));
  }
  return { bindings, warnings };
}

let cachedConfig: KeybindingsLoadResult | null = null;

/** 进程内缓存的键位配置（测试可用 resetKeybindingsCache 重置） */
export function getKeybindings(): KeybindingsLoadResult {
  if (!cachedConfig) cachedConfig = loadKeybindings();
  return cachedConfig;
}

export function resetKeybindingsCache(): void {
  cachedConfig = null;
}
