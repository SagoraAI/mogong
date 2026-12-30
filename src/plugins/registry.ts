import fs from 'node:fs';
import path from 'node:path';
import {
  HOOK_EVENTS,
  type HooksConfig,
  type McpServerConfig,
  mergeSettings,
  mogongHome,
  type Settings,
} from '../config/settings.js';

/**
 * 插件清单（plugin.json）：
 *   {
 *     "name": "my-plugin",
 *     "version": "0.1.0",
 *     "description": "...",
 *     "commands": "commands",        // 相对插件目录的自定义命令目录（默认 commands）
 *     "skills": "skills",            // 相对插件目录的 Skills 目录（默认 skills）
 *     "hooks": { ... },              // 与 settings.hooks 同格式
 *     "mcpServers": { ... }          // 与 settings.mcpServers 同格式
 *   }
 */
export interface PluginManifest {
  name?: string;
  version?: string;
  description?: string;
  enabled?: boolean;
  commands?: string;
  skills?: string;
  hooks?: HooksConfig;
  mcpServers?: Record<string, McpServerConfig>;
}

export interface LoadedPlugin {
  name: string;
  dir: string;
  manifest: PluginManifest;
  source: 'project' | 'user';
}

/** 加载插件：~/.mogong/plugins/<dir>/plugin.json 与 <cwd>/.mogong/plugins/<dir>/plugin.json（同名项目优先） */
export function loadPlugins(cwd: string, homeDir: string = mogongHome()): LoadedPlugin[] {
  const roots: Array<{ dir: string; source: 'project' | 'user' }> = [
    { dir: path.join(homeDir, 'plugins'), source: 'user' },
    { dir: path.join(cwd, '.mogong', 'plugins'), source: 'project' },
  ];
  const map = new Map<string, LoadedPlugin>();
  for (const { dir, source } of roots) {
    let entries: string[];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const entry of entries.sort()) {
      const pluginDir = path.join(dir, entry);
      let manifest: PluginManifest;
      try {
        manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8')) as PluginManifest;
      } catch {
        continue; // 非目录 / 没有清单 / JSON 非法：跳过
      }
      if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) continue;
      if (manifest.enabled === false) continue;
      const name = typeof manifest.name === 'string' && manifest.name.trim() ? manifest.name.trim() : entry;
      map.set(name, { name, dir: pluginDir, manifest, source });
    }
  }
  return [...map.values()];
}

/** 插件提供的 commands / skills 目录（存在的才返回） */
export function pluginContributionDirs(cwd: string, kind: 'commands' | 'skills', homeDir?: string): string[] {
  const out: string[] = [];
  for (const plugin of loadPlugins(cwd, homeDir)) {
    const rel = typeof plugin.manifest[kind] === 'string' ? (plugin.manifest[kind] as string) : kind;
    const dir = path.resolve(plugin.dir, rel);
    try {
      if (fs.statSync(dir).isDirectory()) out.push(dir);
    } catch {
      /* 目录不存在 */
    }
  }
  return out;
}

/** 把插件的 hooks / mcpServers 合并进 settings（用户 settings 在后，优先） */
export function applyPluginSettings(settings: Settings, cwd: string, homeDir?: string): Settings {
  const plugins = loadPlugins(cwd, homeDir);
  if (plugins.length === 0) return settings;
  const pluginSide: Settings = {};
  const hooks: HooksConfig = {};
  const mcpServers: Record<string, McpServerConfig> = {};
  for (const plugin of plugins) {
    for (const ev of HOOK_EVENTS) {
      const extra = plugin.manifest.hooks?.[ev];
      if (extra && extra.length > 0) hooks[ev] = [...(hooks[ev] ?? []), ...extra];
    }
    Object.assign(mcpServers, plugin.manifest.mcpServers ?? {});
  }
  if (Object.keys(hooks).length > 0) pluginSide.hooks = hooks;
  if (Object.keys(mcpServers).length > 0) pluginSide.mcpServers = mcpServers;
  return mergeSettings(pluginSide, settings);
}
