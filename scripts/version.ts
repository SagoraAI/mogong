/**
 * 版本号以 git tag 为唯一权威来源（`v0.1.0`、`v0.2.0-rc.1`）。
 *
 * Usage:
 *   tsx scripts/version.ts build              按 HEAD 的 tag 写 dist/build-info.json（npm run build 自动执行）
 *   tsx scripts/version.ts sync [--version X] 按 tag（或显式版本）写回 package.json
 *   tsx scripts/version.ts check              校验 package.json 与 HEAD 的 tag 一致（prepublishOnly）
 *
 * 不在 tag 上的提交派生出开发版版本号：`0.1.0-dev.<提交数>.<短 sha>[.dirty]`。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { type BuildInfo, parseTagVersion } from '../src/core/version.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgPath = path.join(root, 'package.json');

function git(args: string[]): string | null {
  try {
    const out = execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return out.trim() || null;
  } catch {
    return null;
  }
}

function readPkg(): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as Record<string, unknown>;
}

/** HEAD 上精确指向的 semver 版本 tag（v*）；没有则返回 null */
function exactTag(): string | null {
  const tag = git(['describe', '--tags', '--exact-match', '--match', 'v*']);
  return tag && parseTagVersion(tag) ? tag : null;
}

function currentVersion(): BuildInfo {
  const commit = git(['rev-parse', '--short', 'HEAD']);
  const dirty = (git(['status', '--porcelain']) ?? '').length > 0;
  const tag = exactTag();
  if (tag) {
    return { version: parseTagVersion(tag) as string, source: 'tag', tag, commit, dirty };
  }

  // 不在 tag 上：基于最近的 v* tag 派生开发版版本号，形如 v0.1.0-3-g0fbfe5b[-dirty]
  const described = git(['describe', '--tags', '--long', '--match', 'v*']);
  const m = described ? /^(v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)-(\d+)-g([0-9a-f]+)(-dirty)?$/.exec(described) : null;
  const base = m ? parseTagVersion(m[1] ?? '') : null;
  if (m && base) {
    return {
      version: `${base}-dev.${m[2]}.${m[3]}${dirty ? '.dirty' : ''}`,
      source: 'describe',
      tag: m[1] ?? null,
      commit,
      dirty,
    };
  }

  // 仓库里还没有任何 v* tag（或不在 git 仓库内）：退回 package.json 的版本
  const rawPkgVersion = readPkg().version;
  const pkgVersion = typeof rawPkgVersion === 'string' ? parseTagVersion(rawPkgVersion) : null;
  const suffix = dirty ? '.dirty' : '';
  const version = pkgVersion && commit ? `${pkgVersion}-dev.${commit}${suffix}` : (pkgVersion ?? '0.0.0');
  return { version, source: 'package.json', tag: null, commit, dirty };
}

function writeBuildInfo(info: BuildInfo): void {
  const dir = path.join(root, 'dist');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'build-info.json'), `${JSON.stringify(info, null, 2)}\n`);
}

function writePkgVersion(version: string): void {
  const pkg = readPkg();
  if (pkg.version === version) return;
  pkg.version = version;
  fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
}

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function main(): void {
  const [mode = 'build', ...rest] = process.argv.slice(2);

  if (mode === 'build') {
    const info = currentVersion();
    writeBuildInfo(info);
    const from = info.tag ? `${info.source}, tag ${info.tag}` : info.source;
    process.stdout.write(`version ${info.version} (${from}) -> dist/build-info.json\n`);
    return;
  }

  if (mode === 'sync') {
    const flag = rest.indexOf('--version');
    const explicit = flag >= 0 ? rest[flag + 1] : undefined;
    let version: string;
    if (explicit !== undefined) {
      const parsed = parseTagVersion(explicit);
      if (!parsed) fail(`非法版本号：${explicit}（需要 semver，如 0.2.0 或 0.2.0-rc.1）`);
      version = parsed;
    } else {
      const tag = exactTag();
      if (!tag) fail('HEAD 没有 vX.Y.Z 版本 tag：请先打 tag，或传 --version <版本>');
      version = parseTagVersion(tag) as string;
    }
    writePkgVersion(version);
    process.stdout.write(`package.json version -> ${version}\n`);
    process.stdout.write(`tag: git tag -a v${version} -m "v${version}"\n`);
    return;
  }

  if (mode === 'check') {
    const tag = exactTag();
    if (!tag) fail('HEAD 没有 v* 版本 tag：发布前请先打 tag（git tag -a vX.Y.Z -m "vX.Y.Z"）');
    const version = parseTagVersion(tag) as string;
    const pkgVersion = readPkg().version;
    if (pkgVersion !== version) {
      fail(`package.json 版本 ${String(pkgVersion)} 与 tag ${tag} 不一致，请运行 npm run version:sync`);
    }
    process.stdout.write(`版本一致：${version}（tag ${tag}）\n`);
    return;
  }

  fail(`未知模式：${mode}（可用：build | sync | check）`);
}

main();
