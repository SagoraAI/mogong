import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mogongHome } from '../config/settings.js';
import { ConfigError } from '../core/errors.js';
import type { PluginManifest } from './registry.js';

export interface PluginRegistryEntry {
  name: string;
  description?: string;
  version?: string;
  url?: string;
  path?: string;
}

export interface PluginRegistryIndex {
  plugins?: PluginRegistryEntry[];
}

export interface InstalledPluginInfo {
  name: string;
  version?: string;
  description?: string;
  enabled: boolean;
  dir: string;
}

export function pluginsRoot(homeDir: string = mogongHome()): string {
  return path.join(homeDir, 'plugins');
}

export function readPluginManifest(dir: string): PluginManifest | undefined {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8')) as PluginManifest;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    return raw;
  } catch {
    return undefined;
  }
}

function pluginNameFromManifest(manifest: PluginManifest, dir: string): string {
  const raw = typeof manifest.name === 'string' && manifest.name.trim() ? manifest.name.trim() : path.basename(dir);
  const safe = raw.replace(/[^A-Za-z0-9._-]/g, '-');
  return safe || 'plugin';
}

/** 列出用户插件目录（~/.mogong/plugins）下所有插件，包括 enabled: false 的 */
export function listInstalledPlugins(homeDir: string = mogongHome()): InstalledPluginInfo[] {
  const root = pluginsRoot(homeDir);
  let entries: string[];
  try {
    entries = fs.readdirSync(root);
  } catch {
    return [];
  }
  const out: InstalledPluginInfo[] = [];
  for (const entry of entries.sort()) {
    const dir = path.join(root, entry);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(dir);
    } catch {
      continue;
    }
    if (!stat.isDirectory()) continue;
    const manifest = readPluginManifest(dir);
    if (!manifest) continue;
    out.push({
      name: pluginNameFromManifest(manifest, dir),
      version: manifest.version,
      description: manifest.description,
      enabled: manifest.enabled !== false,
      dir,
    });
  }
  return out;
}

/** 读取插件索引：本地文件路径、file:// 或 http(s) URL，格式 { plugins: [{ name, description, url|path }] } */
export async function loadPluginIndex(registry: string, fetchFn?: typeof fetch): Promise<PluginRegistryEntry[]> {
  let text: string;
  if (/^https?:\/\//i.test(registry)) {
    const fetchImpl: typeof fetch = fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    const res = await fetchImpl(registry, { headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`无法读取插件索引（HTTP ${res.status}）：${registry}`);
    text = await res.text();
  } else {
    const file = registry.startsWith('file://') ? new URL(registry) : path.resolve(registry);
    text = fs.readFileSync(file, 'utf8');
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`插件索引不是合法 JSON：${registry}`);
  }
  const list = Array.isArray(data)
    ? (data as unknown[])
    : Array.isArray((data as PluginRegistryIndex | null)?.plugins)
      ? (data as PluginRegistryIndex).plugins!
      : [];
  return list.filter(
    (e): e is PluginRegistryEntry => Boolean(e) && typeof (e as PluginRegistryEntry).name === 'string',
  );
}

export async function searchPlugins(
  registry: string,
  query: string,
  fetchFn?: typeof fetch,
): Promise<PluginRegistryEntry[]> {
  const entries = await loadPluginIndex(registry, fetchFn);
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  return entries.filter((e) => e.name.toLowerCase().includes(q) || (e.description ?? '').toLowerCase().includes(q));
}

function isGitSpec(spec: string): boolean {
  return (
    /^(git@|ssh:\/\/|git:\/\/)/.test(spec) ||
    /^https?:\/\/.+\.git$/i.test(spec) ||
    /^https?:\/\/(github\.com|gitlab\.com|gitee\.com)\//i.test(spec)
  );
}

export interface InstallPluginOptions {
  cwd?: string;
  homeDir?: string;
  registry?: string;
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
}

/** 安装插件到 ~/.mogong/plugins/<name>：支持本地目录、git URL 或插件索引中的名字 */
export async function installPlugin(spec: string, opts: InstallPluginOptions = {}): Promise<InstalledPluginInfo> {
  const homeDir = opts.homeDir ?? mogongHome();
  const root = pluginsRoot(homeDir);
  let source = spec.trim();
  if (!source) throw new ConfigError('用法：mogong plugin add <本地目录 | git URL | 索引中的插件名>');

  const expand = (p: string): string => path.resolve(opts.cwd ?? process.cwd(), p.replace(/^~(?=\/)/, os.homedir()));
  const looksPath =
    isGitSpec(source) ||
    source.startsWith('.') ||
    source.startsWith('/') ||
    source.startsWith('~') ||
    fs.existsSync(expand(source));

  if (!looksPath) {
    const registry = opts.registry ?? opts.env?.MOGONG_PLUGIN_REGISTRY;
    if (!registry) {
      throw new ConfigError(
        `找不到插件 "${spec}"：它不是本地目录 / git URL，也没有配置插件索引（settings.pluginRegistry 或环境变量 MOGONG_PLUGIN_REGISTRY）。`,
      );
    }
    let entries: PluginRegistryEntry[];
    try {
      entries = await loadPluginIndex(registry, opts.fetchFn);
    } catch (err) {
      throw new ConfigError(`读取插件索引失败：${err instanceof Error ? err.message : String(err)}`);
    }
    const entry = entries.find((e) => e.name === source);
    if (!entry) throw new ConfigError(`插件索引中没有 "${source}"（可用 mogong plugin search <关键词> 查找）。`);
    const target = entry.url ?? entry.path;
    if (!target) throw new ConfigError(`插件索引条目 "${source}" 缺少 url 或 path。`);
    source = target;
  }

  let tmpDir: string | undefined;
  let srcDir: string;
  if (isGitSpec(source)) {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mogong-plugin-'));
    const r = spawnSync('git', ['clone', '--depth', '1', source, tmpDir], { encoding: 'utf8', timeout: 120000 });
    if (r.error) throw new Error(`git clone 失败：${r.error.message}`);
    if (r.status !== 0) {
      throw new Error(`git clone 失败：${(r.stderr || r.stdout || '').trim().slice(0, 300)}`);
    }
    srcDir = tmpDir;
  } else {
    srcDir = expand(source);
  }

  try {
    const manifest = readPluginManifest(srcDir);
    if (!manifest) throw new ConfigError(`不是有效的插件目录（缺少合法的 plugin.json）：${source}`);
    const name = pluginNameFromManifest(manifest, srcDir);
    if (name === '.' || name === '..') throw new ConfigError('插件名无效。');
    fs.mkdirSync(root, { recursive: true });
    const dest = path.join(root, name);
    if (fs.existsSync(dest)) {
      throw new ConfigError(`插件 "${name}" 已安装（${dest}）。先执行 mogong plugin remove ${name} 再重装。`);
    }
    fs.cpSync(srcDir, dest, {
      recursive: true,
      filter: (src) => path.basename(src) !== '.git',
    });
    return {
      name,
      version: manifest.version,
      description: manifest.description,
      enabled: manifest.enabled !== false,
      dir: dest,
    };
  } finally {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/** 卸载用户插件（按目录名或 plugin.json 的 name 匹配），只允许删除 ~/.mogong/plugins 下的目录 */
export function removePlugin(name: string, opts: { homeDir?: string } = {}): { removed: boolean; dir?: string } {
  const homeDir = opts.homeDir ?? mogongHome();
  const root = pluginsRoot(homeDir);
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name === '.' || name === '..') {
    throw new ConfigError(`非法的插件名："${name}"`);
  }
  let target: string | undefined;
  const direct = path.join(root, name);
  try {
    if (fs.statSync(direct).isDirectory()) target = direct;
  } catch {
    /* 继续按清单名查找 */
  }
  if (!target) {
    const found = listInstalledPlugins(homeDir).find((p) => p.name === name);
    if (found) target = found.dir;
  }
  if (!target) return { removed: false };
  const resolvedRoot = path.resolve(root);
  const resolvedTarget = path.resolve(target);
  if (resolvedTarget === resolvedRoot || !resolvedTarget.startsWith(resolvedRoot + path.sep)) {
    throw new ConfigError('拒绝删除插件目录之外的路径。');
  }
  fs.rmSync(resolvedTarget, { recursive: true, force: true });
  return { removed: true, dir: resolvedTarget };
}
