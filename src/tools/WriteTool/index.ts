import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { resolveInputPath } from '../paths.js';
import { defineTool, errResult, okResult } from '../types.js';

const schema = z.object({
  file_path: z.string().describe('要写入的文件路径（绝对路径，或相对当前工作目录的路径）'),
  content: z.string().describe('要写入的完整文件内容'),
});

export const WriteTool = defineTool({
  name: 'Write',
  description:
    '写入文件：创建新文件或完整覆盖已有文件（自动创建父目录）。对已有文件的局部修改应优先使用 Edit 工具；本工具适合新建文件或整体重写。',
  schema,
  readOnly: false,
  async execute({ file_path, content }, ctx) {
    const abs = resolveInputPath(file_path, ctx.cwd);
    try {
      if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
        return errResult(`"${abs}" 是目录，无法写入文件。`);
      }
      const existed = fs.existsSync(abs);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, 'utf8');
      const stat = fs.statSync(abs);
      ctx.fileState.markWritten(abs, stat);
      const bytes = Buffer.byteLength(content, 'utf8');
      const lineCount = content.length === 0 ? 0 : content.split('\n').length;
      return okResult(`${existed ? '已覆盖' : '已创建'} ${abs}（${bytes} 字节，${lineCount} 行）`);
    } catch (err) {
      return errResult(`写入失败 ${abs}：${err instanceof Error ? err.message : String(err)}`);
    }
  },
  formatSummary: ({ file_path, content }) => `${file_path} (${Buffer.byteLength(content, 'utf8')} 字节)`,
  getPaths: ({ file_path }) => [file_path],
});
