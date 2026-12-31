import type { ProviderProfile } from './settings.js';

export interface ProviderPreset extends ProviderProfile {
  type: string;
}

/**
 * 内置 provider 预设：只是模板，用户 settings.providers.<name> 会逐字段覆盖。
 * 国内各家全部通过 OpenAI 兼容协议接入；本项目不包含 Anthropic 适配器。
 */
export const PROVIDER_PRESETS: Record<string, ProviderPreset> = {
  deepseek: {
    type: 'openai-compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    model: 'deepseek-flash',
    contextWindow: 128000,
    models: ['deepseek-flash', 'deepseek-v4-pro'],
  },
  qwen: {
    type: 'openai-compatible',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    apiKeyEnv: 'DASHSCOPE_API_KEY',
    model: 'qwen-plus',
    contextWindow: 131072,
    models: ['qwen-max', 'qwen-plus', 'qwen-turbo', 'qwen3-coder-plus'],
  },
  zhipu: {
    type: 'openai-compatible',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    apiKeyEnv: 'ZHIPUAI_API_KEY',
    model: 'glm-4.6',
    contextWindow: 200000,
    models: ['glm-4.6', 'glm-4.5', 'glm-4-plus', 'glm-4-air'],
  },
  kimi: {
    type: 'openai-compatible',
    baseUrl: 'https://api.moonshot.cn/v1',
    apiKeyEnv: 'MOONSHOT_API_KEY',
    model: 'kimi-k2-turbo-preview',
    contextWindow: 256000,
    models: ['kimi-k2-turbo-preview', 'kimi-k2-0905-preview', 'moonshot-v1-128k'],
  },
  minimax: {
    type: 'openai-compatible',
    baseUrl: 'https://api.minimaxi.com/v1',
    apiKeyEnv: 'MINIMAX_API_KEY',
    model: 'MiniMax-M2',
    contextWindow: 200000,
    models: ['MiniMax-M2'],
  },
  siliconflow: {
    type: 'openai-compatible',
    baseUrl: 'https://api.siliconflow.cn/v1',
    apiKeyEnv: 'SILICONFLOW_API_KEY',
    model: 'deepseek-ai/DeepSeek-V3',
    contextWindow: 128000,
    models: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen3-Coder-480B-A35B-Instruct'],
  },
  openrouter: {
    type: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKeyEnv: 'OPENROUTER_API_KEY',
    contextWindow: 128000,
  },
  openai: {
    type: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    apiKeyEnv: 'OPENAI_API_KEY',
    contextWindow: 128000,
  },
  ollama: {
    type: 'ollama',
    baseUrl: 'http://localhost:11434/v1',
    contextWindow: 32768,
  },
  gemini: {
    type: 'gemini',
    apiKeyEnv: 'GEMINI_API_KEY',
    model: 'gemini-2.5-pro',
    contextWindow: 1048576,
    models: ['gemini-2.5-pro', 'gemini-2.5-flash'],
  },
  mock: {
    type: 'mock',
    model: 'mock',
    contextWindow: 128000,
  },
};

export const PROVIDER_ALIASES: Record<string, string> = {
  dashscope: 'qwen',
  glm: 'zhipu',
  bigmodel: 'zhipu',
  moonshot: 'kimi',
};

/** 自动探测 provider 时检查 Key 环境变量的顺序 */
export const PRESET_DETECT_ORDER = [
  'deepseek',
  'qwen',
  'zhipu',
  'kimi',
  'minimax',
  'siliconflow',
  'openrouter',
  'openai',
  'gemini',
];

export function canonicalProviderName(name: string): string {
  return PROVIDER_ALIASES[name] ?? name;
}
