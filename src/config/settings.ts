import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConfigError, errorMessage } from '../core/errors.js';
import type { StopReason } from '../core/types.js';
import { t } from '../i18n.js';
import type { McpOAuthConfig } from '../mcp/oauth.js';
import { canonicalProviderName, PRESET_DETECT_ORDER, PROVIDER_PRESETS } from './presets.js';

export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'bypassPermissions';

export const PERMISSION_MODES: PermissionMode[] = ['default', 'acceptEdits', 'plan', 'bypassPermissions'];

export function isPermissionMode(v: unknown): v is PermissionMode {
  return typeof v === 'string' && (PERMISSION_MODES as string[]).includes(v);
}

/** mock provider 的单轮脚本 */
export interface MockTurnConfig {
  text?: string;
  thinking?: string;
  toolUse?: Array<{ name: string; input: Record<string, unknown> }>;
  stopReason?: StopReason;
}

export interface ProviderProfile {
  type?: string; // 'openai-compatible' | 'ollama' | 'mock'
  baseUrl?: string;
  apiKey?: string;
  apiKeyEnv?: string;
  model?: string;
  models?: string[];
  contextWindow?: number;
  maxTokens?: number;
  temperature?: number;
  streamUsage?: boolean;
  maxTokensField?: 'max_tokens' | 'max_completion_tokens';
  headers?: Record<string, string>;
  extraBody?: Record<string, unknown>;
  scriptPath?: string;
  script?: MockTurnConfig[];
  timeoutMs?: number;
}

export const HOOK_EVENTS = ['PreToolUse', 'PostToolUse', 'UserPromptSubmit', 'SessionStart', 'Stop'] as const;

export type HookEventName = (typeof HOOK_EVENTS)[number];

export interface HookCommandConfig {
  type?: 'command';
  command: string;
  /** 秒，默认 60 */
  timeout?: number;
}

export interface HookMatcherConfig {
  matcher?: string;
  hooks: HookCommandConfig[];
}

export type HooksConfig = Partial<Record<HookEventName, HookMatcherConfig[]>>;

export interface McpServerConfig {
  /** stdio（默认，需要 command）、http（Streamable HTTP，需要 url）或 sse（legacy HTTP+SSE，需要 url） */
  type?: 'stdio' | 'http' | 'sse';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  disabled?: boolean;
  /** HTTP / SSE 传输启用 OAuth 2.1（true 自动发现；或传详细配置） */
  oauth?: boolean | McpOAuthConfig;
}

export interface WebSearchSettings {
  provider?: 'tavily' | 'brave' | 'custom';
  apiKey?: string;
  apiKeyEnv?: string;
  endpoint?: string;
  maxResults?: number;
}

export interface PermissionsSettings {
  allow?: string[];
  deny?: string[];
  ask?: string[];
  defaultMode?: PermissionMode;
}

export interface Settings {
  provider?: string;
  model?: string;
  maxTokens?: number;
  contextWindow?: number;
  temperature?: number;
  autoCompact?: boolean;
  maxTurns?: number;
  providers?: Record<string, ProviderProfile>;
  permissions?: PermissionsSettings;
  hooks?: HooksConfig;
  mcpServers?: Record<string, McpServerConfig>;
  env?: Record<string, string>;
  theme?: string;
  /** 界面与错误信息语言：zh（默认）或 en；也可用环境变量 MOGONG_LANG */
  language?: 'zh' | 'en';
  /** WebSearch 工具使用的搜索服务配置 */
  webSearch?: WebSearchSettings;
  /** 插件索引文件路径或 URL（mogong plugin search/add 用） */
  pluginRegistry?: string;
  /** 状态行（TUI 底部）渲染方式：内建 HUD 或外部命令 */
  statusLine?: StatusLineSettings;
}

/** 内置 HUD 里的账户余额显示（可选）：GET 一个返回 `balance_infos[].{currency,total_balance}` 的接口 */
export interface StatusLineBalanceSettings {
  /** 余额接口地址；DeepSeek 为 https://api.deepseek.com/user/balance */
  apiUrl: string;
  /** 从哪个环境变量取 API Key；缺省用当前 provider 的 apiKeyEnv */
  apiKeyEnv?: string;
  /** 显示哪个币种的余额，缺省 'CNY' */
  currency?: 'USD' | 'CNY';
  /** 余额缓存秒数，缺省 300 */
  cacheSeconds?: number;
}

/**
 * 状态行配置，语义对标 Claude Code 的 `statusLine`：
 * - `type: 'builtin'`（默认）内建 HUD：每轮费用 · 缓存命中 · 上下文占用 · 会话累计（可选余额）
 * - `type: 'command'` 由外部命令渲染：stdin 收到状态 JSON，stdout 输出状态行文本
 * 不配置则使用墨工默认状态栏。
 */
export interface StatusLineSettings {
  type?: 'builtin' | 'command';
  /** type=command 时必填（缺 command 则回落默认状态栏）；经 shell 执行 */
  command?: string;
  /** 秒；定时重跑（用于刷新余额等外部数据），缺省 0 = 仅在状态变化时刷新 */
  refreshInterval?: number;
  /** 外部命令超时秒数，缺省 3 */
  timeout?: number;
  /** type=builtin 时的余额显示（可选） */
  balance?: StatusLineBalanceSettings;
}

export const DEFAULT_CONTEXT_WINDOW = 128000;
export const DEFAULT_MAX_TOKENS = 8192;
export const DEFAULT_MAX_TURNS = 100;

// ---------------------------------------------------------------------------
// 路径
// ---------------------------------------------------------------------------

export function mogongHome(): string {
  const h = process.env.MOGONG_HOME;
  return h?.trim() ? path.resolve(h) : path.join(os.homedir(), '.mogong');
}

export function projectConfigDir(cwd: string): string {
  return path.join(cwd, '.mogong');
}

/** 按优先级从低到高排列的 settings 文件 */
export function settingsPaths(cwd: string): string[] {
  return [
    path.join(mogongHome(), 'settings.json'),
    path.join(projectConfigDir(cwd), 'settings.json'),
    path.join(projectConfigDir(cwd), 'settings.local.json'),
  ];
}

export function mcpJsonPath(cwd: string): string {
  return path.join(cwd, '.mcp.json');
}

// ---------------------------------------------------------------------------
// 合并
// ---------------------------------------------------------------------------

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function omitUndefined<T extends object>(obj: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out as Partial<T>;
}

export function mergeProfile(base: ProviderProfile, next: ProviderProfile): ProviderProfile {
  const merged: ProviderProfile = { ...base, ...omitUndefined(next) };
  if (base.headers || next.headers) {
    const headers = { ...(base.headers ?? {}), ...(next.headers ?? {}) };
    if (Object.keys(headers).length > 0) merged.headers = headers;
    else delete merged.headers;
  }
  if (base.extraBody || next.extraBody) {
    const extraBody = { ...(base.extraBody ?? {}), ...(next.extraBody ?? {}) };
    if (Object.keys(extraBody).length > 0) merged.extraBody = extraBody;
    else delete merged.extraBody;
  }
  return merged;
}

export function mergeSettings(base: Settings, next: Settings): Settings {
  const out: Settings = { ...base, ...omitUndefined(next) };

  if (base.providers || next.providers) {
    const providers: Record<string, ProviderProfile> = {};
    for (const [name, p] of Object.entries(base.providers ?? {})) providers[name] = { ...p };
    for (const [name, p] of Object.entries(next.providers ?? {})) {
      providers[name] = mergeProfile(providers[name] ?? {}, p);
    }
    out.providers = providers;
  }

  if (base.permissions || next.permissions) {
    const permissions: PermissionsSettings = {};
    const allow = [...(base.permissions?.allow ?? []), ...(next.permissions?.allow ?? [])];
    const deny = [...(base.permissions?.deny ?? []), ...(next.permissions?.deny ?? [])];
    const ask = [...(base.permissions?.ask ?? []), ...(next.permissions?.ask ?? [])];
    if (allow.length > 0) permissions.allow = allow;
    if (deny.length > 0) permissions.deny = deny;
    if (ask.length > 0) permissions.ask = ask;
    const mode = next.permissions?.defaultMode ?? base.permissions?.defaultMode;
    if (mode) permissions.defaultMode = mode;
    out.permissions = permissions;
  }

  if (base.hooks || next.hooks) {
    const hooks: HooksConfig = {};
    for (const ev of HOOK_EVENTS) {
      const list = [...(base.hooks?.[ev] ?? []), ...(next.hooks?.[ev] ?? [])];
      if (list.length > 0) hooks[ev] = list;
    }
    out.hooks = hooks;
  }

  if (base.mcpServers || next.mcpServers) {
    out.mcpServers = { ...(base.mcpServers ?? {}), ...(next.mcpServers ?? {}) };
  }

  if (base.env || next.env) {
    out.env = { ...(base.env ?? {}), ...(next.env ?? {}) };
  }

  // statusLine 逐字段合并（项目配置可只覆盖 type / command / balance 的一部分）
  if (base.statusLine || next.statusLine) {
    const statusLine: StatusLineSettings = {
      ...(base.statusLine ?? {}),
      ...omitUndefined(next.statusLine ?? {}),
    };
    if (base.statusLine?.balance || next.statusLine?.balance) {
      const balance = {
        ...base.statusLine?.balance,
        ...omitUndefined(next.statusLine?.balance ?? {}),
      } as StatusLineBalanceSettings;
      if (balance.apiUrl) statusLine.balance = balance;
    }
    out.statusLine = statusLine;
  }

  return out;
}

// ---------------------------------------------------------------------------
// 加载
// ---------------------------------------------------------------------------

function readJsonFile(file: string): unknown {
  if (!fs.existsSync(file)) return undefined;
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new ConfigError(t('settings.unreadableConfig', { file, error: errorMessage(err) }));
  }
  if (text.trim() === '') return undefined;
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new ConfigError(t('settings.invalidJson', { file, error: errorMessage(err) }));
  }
}

export interface LoadedSettings {
  settings: Settings;
  /** 实际存在的配置文件（从低到高优先级） */
  files: string[];
}

export function loadSettingsWithInfo(cwd: string, env: NodeJS.ProcessEnv = process.env): LoadedSettings {
  let merged: Settings = {};
  const files: string[] = [];

  const ordered = [...settingsPaths(cwd), mcpJsonPath(cwd)];
  for (const file of ordered) {
    let raw: unknown;
    raw = readJsonFile(file);
    if (raw === undefined) continue;
    if (!isPlainObject(raw)) throw new ConfigError(t('settings.topLevelNotObject', { file }));
    files.push(file);
    if (file === mcpJsonPath(cwd)) {
      if (isPlainObject(raw.mcpServers)) {
        merged = mergeSettings(merged, { mcpServers: raw.mcpServers as Record<string, McpServerConfig> });
      }
    } else {
      merged = mergeSettings(merged, raw as Settings);
    }
  }
  void env;
  return { settings: merged, files };
}

export function loadSettings(cwd: string, env: NodeJS.ProcessEnv = process.env): Settings {
  return loadSettingsWithInfo(cwd, env).settings;
}

// ---------------------------------------------------------------------------
// Provider / Model 解析
// ---------------------------------------------------------------------------

export interface ResolveModelInput {
  provider?: string;
  model?: string;
}

export interface ResolvedModelConfig {
  providerName: string;
  profile: ProviderProfile & { type: string };
  model: string;
  /** 最上层显式配置/选择的是模型别名（如 "default"）时记录该别名，用于界面展示 "default (<解析后的模型>)" */
  modelAlias?: string;
  contextWindow: number;
  maxTokens: number;
  temperature?: number;
}

export function resolveApiKey(profile: ProviderProfile, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (profile.apiKey) return profile.apiKey;
  if (profile.apiKeyEnv && env[profile.apiKeyEnv]) return env[profile.apiKeyEnv];
  if (env.MOGONG_API_KEY) return env.MOGONG_API_KEY;
  return undefined;
}

/** 模型别名：字面量 "default" 表示“使用默认模型”，不会作为真实模型名发给接口 */
export const DEFAULT_MODEL_ALIAS = 'default';

export function isDefaultModelAlias(model: string | undefined): boolean {
  return typeof model === 'string' && model.trim().toLowerCase() === DEFAULT_MODEL_ALIAS;
}

export function isLocalBaseUrl(baseUrl: string | undefined): boolean {
  if (!baseUrl) return false;
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

function findUserProfile(
  settings: Settings,
  canonicalName: string,
  requestedName?: string,
): ProviderProfile | undefined {
  const providers = settings.providers ?? {};
  if (requestedName && providers[requestedName]) return providers[requestedName];
  if (providers[canonicalName]) return providers[canonicalName];
  for (const [key, value] of Object.entries(providers)) {
    if (canonicalProviderName(key) === canonicalName) return value;
  }
  return undefined;
}

export function autoDetectProvider(settings: Settings, env: NodeJS.ProcessEnv = process.env): string | undefined {
  // 1) settings.providers 中配置了可用 Key 的 profile
  for (const name of Object.keys(settings.providers ?? {})) {
    const canonical = canonicalProviderName(name);
    const profile = mergeProfile(PROVIDER_PRESETS[canonical] ?? {}, settings.providers?.[name] ?? {});
    if (profile.type === 'mock') continue;
    if (resolveApiKey(profile, env)) return canonical;
  }
  // 2) 环境变量里出现的内置预设 Key
  for (const name of PRESET_DETECT_ORDER) {
    const preset = PROVIDER_PRESETS[name];
    if (preset.apiKeyEnv && env[preset.apiKeyEnv]) return name;
  }
  return undefined;
}

function noProviderMessage(env: NodeJS.ProcessEnv): string {
  return t('settings.noProvider', {
    presets: Object.keys(PROVIDER_PRESETS).join(' / '),
    home: env.MOGONG_HOME ?? (env.MOGONG_LANG?.startsWith('en') ? '(default ~/.mogong)' : '(默认 ~/.mogong)'),
  });
}

export function resolveModelConfig(
  settings: Settings,
  cli: ResolveModelInput = {},
  env: NodeJS.ProcessEnv = process.env,
): ResolvedModelConfig {
  let requestedProvider = cli.provider ?? env.MOGONG_PROVIDER ?? settings.provider;
  let requestedModel = cli.model;

  // 支持 --model provider/model（仅当第一段匹配已知 provider 时才拆分，避免误拆 openrouter 的 "org/model"）
  if (!requestedProvider && requestedModel && requestedModel.includes('/')) {
    const slash = requestedModel.indexOf('/');
    const head = requestedModel.slice(0, slash);
    const tail = requestedModel.slice(slash + 1);
    const headCanonical = canonicalProviderName(head);
    const knownHead = Boolean(PROVIDER_PRESETS[headCanonical]) || Boolean(settings.providers?.[head]);
    if (knownHead && tail.length > 0) {
      requestedProvider = head;
      requestedModel = tail;
    }
  }

  let name: string | undefined;
  if (requestedProvider) {
    name = canonicalProviderName(requestedProvider);
    const preset = PROVIDER_PRESETS[name];
    const userProfile = findUserProfile(settings, name, requestedProvider);
    if (!preset && !userProfile) {
      throw new ConfigError(
        t('settings.unknownProvider', {
          provider: requestedProvider,
          presets: Object.keys(PROVIDER_PRESETS).join(' / '),
        }),
      );
    }
  } else {
    name = autoDetectProvider(settings, env);
    if (!name) throw new ConfigError(noProviderMessage(env));
  }

  const preset = PROVIDER_PRESETS[name] ?? {};
  const userProfile = findUserProfile(settings, name, requestedProvider?.trim()) ?? {};
  const merged = mergeProfile(preset, userProfile);
  const type = merged.type ?? (name === 'mock' ? 'mock' : name === 'ollama' ? 'ollama' : 'openai-compatible');

  // 最上层显式配置/选择的模型值（不含预设默认）；若是别名，界面展示 "default (<解析后的模型>)"
  const explicitModel = [requestedModel, env.MOGONG_MODEL, settings.model, userProfile.model].find(
    (m) => typeof m === 'string' && m.trim() !== '',
  );
  const modelAlias = isDefaultModelAlias(explicitModel) ? DEFAULT_MODEL_ALIAS : undefined;

  // 每一层遇到别名 "default" 都跳过，继续回退到下一层（最终落到预设默认模型）
  const model = [
    requestedModel,
    env.MOGONG_MODEL,
    settings.model,
    merged.model,
    preset.model,
    type === 'mock' ? 'mock' : undefined,
  ].find((m) => typeof m === 'string' && m.trim() !== '' && !isDefaultModelAlias(m));

  if (!model) {
    throw new ConfigError(t('settings.missingModel', { provider: name }));
  }

  const contextWindow = merged.contextWindow ?? settings.contextWindow ?? DEFAULT_CONTEXT_WINDOW;
  const maxTokens = merged.maxTokens ?? settings.maxTokens ?? DEFAULT_MAX_TOKENS;
  const temperature = merged.temperature ?? settings.temperature;

  return {
    providerName: name,
    profile: { ...merged, type, model },
    model,
    modelAlias,
    contextWindow,
    maxTokens,
    temperature,
  };
}

/** 将 profile 中可能敏感的字段脱敏（供 mogong config 展示） */
export function redactProfile(profile: ProviderProfile): ProviderProfile {
  const out: ProviderProfile = { ...profile };
  if (out.apiKey) out.apiKey = '***';
  if (out.headers) {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(out.headers)) {
      headers[k] = /authorization|api[-_]?key|token|secret/i.test(k) ? '***' : v;
    }
    out.headers = headers;
  }
  return out;
}
