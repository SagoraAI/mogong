import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const APP_NAME = 'mogong';

/**
 * 版本号的权威来源是 git tag（`v0.1.0`、`v0.2.0-rc.1` 这类，`v` 前缀不属于版本号本体）。
 * 构建时 scripts/version.ts 按 tag 派生版本写入 `dist/build-info.json`，运行时优先读它；
 * 没有该文件（例如直接从源码运行、或从 tarball 安装且未构建）时回退到 `package.json`。
 */

/** semver（含预发布标识；不接受 build metadata） */
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** 把 tag 或版本字符串规范化为 semver 版本号（去掉 `v` 前缀）；非法输入返回 null。 */
export function parseTagVersion(input: string): string | null {
  const raw = input.trim().replace(/^v/, '');
  return SEMVER_RE.test(raw) ? raw : null;
}

/** 构建期写入的版本信息（见 scripts/version.ts） */
export interface BuildInfo {
  version: string;
  source: 'tag' | 'describe' | 'package.json';
  tag: string | null;
  commit: string | null;
  dirty: boolean;
}

function readJson<T>(url: URL): T | null {
  try {
    return JSON.parse(fs.readFileSync(fileURLToPath(url), 'utf8')) as T;
  } catch {
    return null;
  }
}

function readVersion(): string {
  // src/core/version.ts 与 dist/core/version.js 都在各自目录树下一级，
  // 因此 `../build-info.json` 分别指向 src/ 与 dist/（后者由构建写入）。
  const info = readJson<Partial<BuildInfo>>(new URL('../build-info.json', import.meta.url));
  if (typeof info?.version === 'string' && SEMVER_RE.test(info.version)) return info.version;
  const pkg = readJson<{ version?: string }>(new URL('../../package.json', import.meta.url));
  if (typeof pkg?.version === 'string' && SEMVER_RE.test(pkg.version)) return pkg.version;
  return '0.0.0';
}

export const VERSION = readVersion();
