import type { ProviderProfile } from '../config/settings.js';
import { ConfigError } from '../core/errors.js';
import type { Provider } from '../core/types.js';
import { GeminiProvider } from './gemini.js';
import { MockProvider } from './mock.js';
import { OllamaNativeProvider } from './ollama.js';
import { OpenAICompatibleProvider } from './openai.js';

export interface CreateProviderDeps {
  fetchFn?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}

export function createProvider(name: string, profile: ProviderProfile, deps: CreateProviderDeps = {}): Provider {
  const type = profile.type ?? (name === 'mock' ? 'mock' : name === 'ollama' ? 'ollama' : 'openai-compatible');
  switch (type) {
    case 'openai-compatible':
      return new OpenAICompatibleProvider({
        id: name,
        profile: { ...profile, type },
        fetchFn: deps.fetchFn,
        env: deps.env,
      });
    case 'ollama':
      return new OpenAICompatibleProvider({
        id: name,
        profile: { baseUrl: 'http://localhost:11434/v1', ...profile, type: 'ollama' },
        fetchFn: deps.fetchFn,
        env: deps.env,
      });
    case 'ollama-native':
      return new OllamaNativeProvider({
        id: name,
        profile: { baseUrl: 'http://localhost:11434', ...profile, type: 'ollama-native' },
        fetchFn: deps.fetchFn,
        env: deps.env,
      });
    case 'gemini':
      return new GeminiProvider({
        id: name,
        profile: { baseUrl: 'https://generativelanguage.googleapis.com', ...profile, type: 'gemini' },
        fetchFn: deps.fetchFn,
        env: deps.env,
      });
    case 'mock':
      return new MockProvider({ id: name, profile });
    default:
      throw new ConfigError(
        `不支持的 provider 类型 "${type}"（provider "${name}"）。已支持：openai-compatible、ollama、ollama-native、gemini、mock。`,
      );
  }
}

export { GeminiProvider } from './gemini.js';
export { MockProvider } from './mock.js';
export { OllamaNativeProvider } from './ollama.js';
export { OpenAICompatibleProvider } from './openai.js';
export { parseSSE } from './sse.js';
