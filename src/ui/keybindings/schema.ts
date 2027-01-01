import { KEYBINDING_ACTIONS, KEYBINDING_CONTEXTS } from './types.js';

/**
 * keybindings.json 的结构描述。
 * 文件为数组：每个元素 `{ "context": ..., "bindings": { "<keystroke or chord>": <action | null> } }`。
 */
export const KEYBINDINGS_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    required: ['context', 'bindings'],
    properties: {
      context: { type: 'string', enum: [...KEYBINDING_CONTEXTS] },
      bindings: {
        type: 'object',
        additionalProperties: {
          anyOf: [{ type: 'string', enum: [...KEYBINDING_ACTIONS] }, { type: 'null' }],
        },
        description: '键位（如 ctrl+t、ctrl+x ctrl+e）映射到动作名；null 表示解绑默认键位',
      },
    },
  },
} as const;

/** 判断动作名是否合法（供加载与校验共用） */
export function isKeybindingAction(action: string): boolean {
  return (KEYBINDING_ACTIONS as readonly string[]).includes(action);
}

/** 判断上下文名是否合法 */
export function isKeybindingContext(context: string): boolean {
  return (KEYBINDING_CONTEXTS as readonly string[]).includes(context);
}
