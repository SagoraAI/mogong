import fs from 'node:fs';
import { z } from 'zod';
import { isBinaryBuffer, resolveInputPath } from '../paths.js';
import { defineTool, errResult, okResult } from '../types.js';

const MAX_LINE_CHARS = 2000;
const DEFAULT_LIMIT = 1500;

const schema = z.object({
  file_path: z.string().describe('要读取的文件路径（绝对路径，或相对当前工作目录的路径）'),
  offset: z.number().int().min(1).optional().describe('从第几行开始读取（1 基），默认 1'),
  limit: z.number().int().min(1).max(20000).optional().describe('最多读取多少行，默认 1500'),
});

export const ReadTool = defineTool({
  name: 'Read',
  description:
    '读取文件内容，返回带行号的文本（每行格式：行号 + 制表符 + 内容）。默认最多读取 1500 行，可用 offset/limit 分段读取；超长行会被截断；二进制文件会被拒绝。修改已有文件前必须先用本工具读取。',
  schema,
  readOnly: true,
  async execute({ file_path, offset, limit }, ctx) {
    const abs = resolveInputPath(file_path, ctx.cwd);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(abs);
    } catch {
      return errResult(`文件不存在：${abs}`);
    }
    if (stat.isDirectory()) {
      return errResult(`"${abs}" 是目录，不是文件。请用 Glob 或 Grep 查找文件。`);
    }
    let buf: Buffer;
    try {
      buf = fs.readFileSync(abs);
    } catch (err) {
      return errResult(`无法读取文件 ${abs}：${err instanceof Error ? err.message : String(err)}`);
    }
    if (isBinaryBuffer(buf)) {
      return errResult(`无法读取二进制文件：${abs}`);
    }
    const text = buf.toString('utf8');
    ctx.fileState.markRead(abs, stat);
    if (text.length === 0) {
      return okResult(`(空文件 ${abs})`);
    }
    const lines = text.split(/\r?\n/);
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
    const total = lines.length;
    const start = Math.max(1, offset ?? 1);
    if (start > total) {
      return errResult(`offset ${start} 超出文件总行数 ${total}（${abs}）。`);
    }
    const count = limit ?? DEFAULT_LIMIT;
    const end = Math.min(total, start + count - 1);
    const out: string[] = [];
    for (let i = start - 1; i < end; i++) {
      let line = lines[i] ?? '';
      if (line.length > MAX_LINE_CHARS) {
        line = `${line.slice(0, MAX_LINE_CHARS)}… [该行过长，已截断（原长 ${line.length} 字符）]`;
      }
      out.push(`${String(i + 1).padStart(6, ' ')}\t${line}`);
    }
    let result = out.join('\n');
    if (end < total) {
      result += `\n\n（文件共 ${total} 行，已显示第 ${start}-${end} 行；可用 offset/limit 继续读取）`;
    }
    return okResult(result);
  },
  formatSummary: ({ file_path, offset, limit }) => {
    if (offset !== undefined || limit !== undefined) {
      return `${file_path} [${offset ?? 1}${limit !== undefined ? `+${limit}` : '+'}]`;
    }
    return file_path;
  },
  getPaths: ({ file_path }) => [file_path],
});
