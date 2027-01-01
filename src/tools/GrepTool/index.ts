import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { displayPath, globToRegExp, isBinaryBuffer, resolveInputPath, toPosix, walkFiles } from '../paths.js';
import { defineTool, errResult, okResult } from '../types.js';

const MAX_FILES = 200;
const MAX_CONTENT_MATCHES = 500;
const MAX_LINE_CHARS = 500;

const schema = z.object({
  pattern: z.string().min(1).describe('要搜索的正则表达式'),
  path: z.string().optional().describe('搜索的文件或目录（默认当前工作目录）'),
  glob: z.string().optional().describe('只搜索匹配该 glob 的文件，例如 "*.ts" 或 "src/**/*.tsx"'),
  output_mode: z
    .enum(['content', 'files_with_matches', 'count'])
    .optional()
    .describe('content：匹配行（带行号）；files_with_matches：只列文件名（默认）；count：每个文件的匹配数'),
  ignore_case: z.boolean().optional().describe('是否忽略大小写'),
});

export const GrepTool = defineTool({
  name: 'Grep',
  description:
    '用正则表达式搜索文件内容（跳过二进制文件与 node_modules/.git 等目录）。output_mode 默认 files_with_matches；content 模式返回 路径:行号: 匹配行；count 模式返回 路径:匹配数；可用 glob 过滤文件。',
  schema,
  readOnly: true,
  async execute({ pattern, path: searchPath, glob, output_mode, ignore_case }, ctx) {
    let re: RegExp;
    try {
      re = new RegExp(pattern, ignore_case ? 'i' : '');
    } catch (err) {
      return errResult(`无效的正则表达式 "${pattern}"：${err instanceof Error ? err.message : String(err)}`);
    }
    const base = resolveInputPath(searchPath ?? '.', ctx.cwd);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(base);
    } catch {
      return errResult(`路径不存在：${base}`);
    }

    let globRe: RegExp | null = null;
    if (glob) {
      let g = glob.replace(/\\/g, '/');
      if (!g.includes('/')) g = `**/${g}`;
      try {
        globRe = globToRegExp(g);
      } catch {
        return errResult(`无效的 glob 过滤模式 "${glob}"。`);
      }
    }

    const candidates = stat.isDirectory() ? walkFiles(base) : [base];
    const filtered = globRe ? candidates.filter((f) => globRe!.test(toPosix(path.relative(base, f)))) : candidates;

    const mode = output_mode ?? 'files_with_matches';
    const outLines: string[] = [];
    let matchedFiles = 0;
    let totalMatches = 0;
    let truncated = false;

    for (const file of filtered) {
      let buf: Buffer;
      try {
        buf = fs.readFileSync(file);
      } catch {
        continue;
      }
      if (isBinaryBuffer(buf)) continue;
      const text = buf.toString('utf8');
      const lines = text.split(/\r?\n/);
      const contentLines: string[] = [];
      let fileMatches = 0;
      for (let i = 0; i < lines.length; i++) {
        if (!re.test(lines[i] ?? '')) continue;
        fileMatches++;
        totalMatches++;
        if (mode === 'content') {
          let line = lines[i] ?? '';
          if (line.length > MAX_LINE_CHARS) line = `${line.slice(0, MAX_LINE_CHARS)}…`;
          contentLines.push(`${displayPath(file, ctx.cwd)}:${i + 1}: ${line}`);
          if (totalMatches >= MAX_CONTENT_MATCHES) {
            truncated = true;
            break;
          }
        }
      }
      if (fileMatches === 0) continue;
      matchedFiles++;
      if (mode === 'files_with_matches') {
        outLines.push(displayPath(file, ctx.cwd));
      } else if (mode === 'count') {
        outLines.push(`${displayPath(file, ctx.cwd)}:${fileMatches}`);
      } else {
        outLines.push(...contentLines);
      }
      if (truncated) break;
      if (mode !== 'content' && matchedFiles >= MAX_FILES) {
        truncated = true;
        break;
      }
    }

    if (matchedFiles === 0) return okResult('未找到匹配（No matches found）。');
    let result = outLines.join('\n');
    if (truncated) result += '\n…（结果过多，已截断）';
    return okResult(result);
  },
  formatSummary: ({ pattern, path: p, glob }) => `${pattern}${glob ? ` [${glob}]` : ''}${p ? ` @ ${p}` : ''}`,
  getResource: ({ pattern }) => pattern,
  getPaths: ({ path: p }) => (p ? [p] : []),
});
