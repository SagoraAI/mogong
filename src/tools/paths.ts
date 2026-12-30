import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** 展开 ~ 并相对 cwd 解析为绝对路径 */
export function resolveInputPath(inputPath: string, cwd: string): string {
  let p = inputPath.trim();
  if (p === '~') p = os.homedir();
  else if (p.startsWith('~/')) p = path.join(os.homedir(), p.slice(2));
  return path.resolve(cwd, p);
}

export function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

/** child 是否位于 parent 目录内（含相等）；基于词法路径 */
export function isWithinDir(parent: string, child: string): boolean {
  // Windows 路径大小写不敏感：比较前统一小写
  const p = process.platform === 'win32' ? parent.toLowerCase() : parent;
  const c = process.platform === 'win32' ? child.toLowerCase() : child;
  const rel = path.relative(p, c);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

export function realCwd(cwd: string): string {
  try {
    return fs.realpathSync(cwd);
  } catch {
    return path.resolve(cwd);
  }
}

/**
 * 求一个（可能尚不存在的）目标路径的真实位置：
 * 已存在则 realpath；不存在则对最近的已存在祖先做 realpath 再拼回剩余部分。
 * 用于写入前的符号链接逃逸校验。
 */
export function resolveRealTarget(absPath: string): string {
  try {
    return fs.realpathSync(absPath);
  } catch {
    /* 不存在，继续向上找祖先 */
  }
  const parts: string[] = [];
  let cur = path.resolve(absPath);
  for (let i = 0; i < 64; i++) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    parts.unshift(path.basename(cur));
    cur = parent;
    try {
      const real = fs.realpathSync(cur);
      return path.join(real, ...parts);
    } catch {
      /* 继续向上 */
    }
  }
  return path.resolve(absPath);
}

export const DEFAULT_IGNORE_DIRS: ReadonlySet<string> = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'coverage',
  '.next',
  '.nuxt',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  '.idea',
  '.vscode',
  '.cache',
  '.turbo',
  '.mogong',
]);

export interface WalkOptions {
  ignoreDirs?: ReadonlySet<string>;
  maxFiles?: number;
}

/** 递归遍历目录下的所有普通文件（不跟随符号链接目录） */
export function walkFiles(root: string, opts: WalkOptions = {}): string[] {
  const ignoreDirs = opts.ignoreDirs ?? DEFAULT_IGNORE_DIRS;
  const maxFiles = opts.maxFiles ?? 20000;
  const out: string[] = [];
  const stack: string[] = [root];
  while (stack.length > 0 && out.length < maxFiles) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (out.length >= maxFiles) break;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (ignoreDirs.has(entry.name)) continue;
        stack.push(full);
      } else if (entry.isFile()) {
        out.push(full);
      }
    }
  }
  return out;
}

/** 判断一段缓冲区是否像二进制文件（前 8000 字节含 NUL） */
export function isBinaryBuffer(buf: Uint8Array): boolean {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

/** 路径相对 cwd 展示（cwd 内用相对路径，否则用绝对路径） */
export function displayPath(absPath: string, cwd: string): string {
  const rel = path.relative(cwd, absPath);
  if (rel === '') return '.';
  if (rel.startsWith(`..${path.sep}`) || rel === '..' || path.isAbsolute(rel)) return absPath;
  return toPosix(rel);
}

// ---------------------------------------------------------------------------
// glob
// ---------------------------------------------------------------------------

function escapeRegexChar(ch: string): string {
  return /[\\^$.*+?()[\]{}|]/.test(ch) ? `\\${ch}` : ch;
}

/** 将简单 glob（支持 *、**、?、{a,b}、[abc]）转换为锚定正则（/ 为分隔符） */
export function globToRegExp(pattern: string): RegExp {
  let pat = pattern.replace(/\\/g, '/');
  if (pat.startsWith('./')) pat = pat.slice(2);

  // 末尾的 /** 表示目录下所有内容；a/** 匹配 a/...，同时 a 自身在 "**/" 规则下自然处理
  let src = '';
  let i = 0;
  while (i < pat.length) {
    const ch = pat[i]!;
    if (ch === '*') {
      if (pat[i + 1] === '*') {
        // ** 或 **/
        if (pat[i + 2] === '/') {
          src += '(?:.*/)?';
          i += 3;
          continue;
        }
        src += '.*';
        i += 2;
        continue;
      }
      src += '[^/]*';
      i += 1;
      continue;
    }
    if (ch === '?') {
      src += '[^/]';
      i += 1;
      continue;
    }
    if (ch === '[') {
      const close = pat.indexOf(']', i + 1);
      if (close !== -1) {
        let cls = pat.slice(i + 1, close);
        if (cls.startsWith('!')) cls = `^${cls.slice(1)}`;
        src += `[${cls.replace(/\\/g, '\\\\')}]`;
        i = close + 1;
        continue;
      }
      src += '\\[';
      i += 1;
      continue;
    }
    if (ch === '{') {
      // 找到配对的 }（不支持嵌套花括号）
      const close = pat.indexOf('}', i + 1);
      if (close !== -1) {
        const options = pat.slice(i + 1, close).split(',');
        src += `(?:${options.map((o) => globFragmentToRegex(o)).join('|')})`;
        i = close + 1;
        continue;
      }
      src += '\\{';
      i += 1;
      continue;
    }
    src += escapeRegexChar(ch);
    i += 1;
  }
  return new RegExp(`^${src}$`);
}

function globFragmentToRegex(fragment: string): string {
  let out = '';
  for (const ch of fragment) {
    if (ch === '*') out += '[^/]*';
    else if (ch === '?') out += '[^/]';
    else out += escapeRegexChar(ch);
  }
  return out;
}

/** 路径 glob 匹配：pattern 相对路径匹配 relativePath；不含 / 的 pattern 同时匹配 basename */
export function matchPathGlob(pattern: string, relativePath: string): boolean {
  const rel = relativePath.replace(/\\/g, '/').replace(/^\.\//, '');
  const pat = pattern.replace(/\\/g, '/').replace(/^\.\//, '');
  try {
    if (globToRegExp(pat).test(rel)) return true;
    if (!pat.includes('/')) {
      const base = rel.slice(rel.lastIndexOf('/') + 1);
      return globToRegExp(pat).test(base);
    }
  } catch {
    return false;
  }
  return false;
}
