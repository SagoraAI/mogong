import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { displayPath, globToRegExp, resolveInputPath, toPosix, walkFiles } from '../paths.js';
import { defineTool, errResult, okResult } from '../types.js';

const MAX_RESULTS = 200;

const schema = z.object({
  pattern: z.string().min(1).describe('glob 模式，例如 "**/*.ts"、"src/**/*.test.ts"、"*.md"'),
  path: z.string().optional().describe('搜索根目录（绝对路径或相对当前工作目录），默认当前工作目录'),
});

export const GlobTool = defineTool({
  name: 'Glob',
  description:
    '按 glob 模式查找文件路径（支持 *、**、?、{a,b}）。默认跳过 node_modules、.git、dist 等目录；结果按修改时间倒序，最多返回 200 条。用于按文件名/路径模式定位文件。',
  schema,
  readOnly: true,
  async execute({ pattern, path: searchPath }, ctx) {
    const base = resolveInputPath(searchPath ?? '.', ctx.cwd);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(base);
    } catch {
      return errResult(`路径不存在：${base}`);
    }
    if (!stat.isDirectory()) {
      return errResult(`"${base}" 不是目录。`);
    }

    let pat = pattern.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!pat.includes('/')) pat = `**/${pat}`;
    let re: RegExp;
    try {
      re = globToRegExp(pat);
    } catch (err) {
      return errResult(`无效的 glob 模式 "${pattern}"：${err instanceof Error ? err.message : String(err)}`);
    }

    const files = walkFiles(base);
    const matches = files.filter((file) => re.test(toPosix(path.relative(base, file))));
    if (matches.length === 0) return okResult('未找到匹配的文件（No files found）。');

    const withTime = matches.slice(0, 5000).map((file) => {
      let mtime = 0;
      try {
        mtime = fs.statSync(file).mtimeMs;
      } catch {
        /* ignore */
      }
      return { file, mtime };
    });
    withTime.sort((a, b) => b.mtime - a.mtime);
    const shown = withTime.slice(0, MAX_RESULTS).map((x) => displayPath(x.file, ctx.cwd));
    let result = shown.join('\n');
    if (matches.length > MAX_RESULTS) {
      result += `\n\n（共 ${matches.length} 个匹配，仅显示最近的 ${MAX_RESULTS} 个）`;
    }
    return okResult(result);
  },
  formatSummary: ({ pattern, path: p }) => (p ? `${pattern} @ ${p}` : pattern),
  getPaths: ({ path: p }) => (p ? [p] : []),
});
