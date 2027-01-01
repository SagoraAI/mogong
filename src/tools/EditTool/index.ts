import fs from 'node:fs';
import { z } from 'zod';
import { formatDiff } from '../../utils/diff.js';
import { resolveInputPath } from '../paths.js';
import { defineTool, errResult, okResult } from '../types.js';

const schema = z.object({
  file_path: z.string().describe('要编辑的文件路径（绝对路径，或相对当前工作目录的路径）'),
  old_string: z.string().describe('要被替换的原文（必须与文件内容完全一致，且默认必须唯一出现）'),
  new_string: z.string().describe('替换后的新文本'),
  replace_all: z.boolean().optional().describe('为 true 时替换所有出现（默认 false，要求 old_string 唯一）'),
});

export const EditTool = defineTool({
  name: 'Edit',
  description:
    '在文件中做精确字符串替换：old_string 必须在文件中恰好出现一次（除非 replace_all 为 true）。编辑前必须先用 Read 工具读取该文件；若读取后文件又被修改过，需要重新读取后再编辑。',
  schema,
  readOnly: false,
  async execute({ file_path, old_string, new_string, replace_all }, ctx) {
    const abs = resolveInputPath(file_path, ctx.cwd);
    if (!fs.existsSync(abs)) {
      return errResult(`文件不存在：${abs}`);
    }
    try {
      const stat = fs.statSync(abs);
      if (stat.isDirectory()) return errResult(`"${abs}" 是目录，无法编辑。`);

      const prior = ctx.fileState.get(abs);
      if (!prior) {
        return errResult(`尚未读取文件 ${abs}：编辑前请先用 Read 工具读取该文件。`);
      }
      if (Math.abs(stat.mtimeMs - prior.mtimeMs) > 1 || stat.size !== prior.size) {
        return errResult(`文件 ${abs} 自上次读取后已被修改。请先用 Read 工具重新读取，再进行编辑。`);
      }

      if (old_string.length === 0) return errResult('old_string 不能为空。');
      if (old_string === new_string) return errResult('old_string 与 new_string 完全相同，没有可做的修改。');

      const content = fs.readFileSync(abs, 'utf8');
      const occurrences = content.split(old_string).length - 1;
      if (occurrences === 0) {
        return errResult(`在 ${abs} 中找不到要替换的文本。请确认 old_string 与文件内容完全一致（包括空白与缩进）。`);
      }
      if (occurrences > 1 && !replace_all) {
        return errResult(
          `在 ${abs} 中找到 ${occurrences} 处匹配 old_string。请提供更多上下文使 old_string 唯一，或设置 replace_all: true 替换全部。`,
        );
      }

      const updated = replace_all
        ? content.split(old_string).join(new_string)
        : content.replace(old_string, () => new_string);
      fs.writeFileSync(abs, updated, 'utf8');
      ctx.fileState.markWritten(abs, fs.statSync(abs));

      const replaced = replace_all ? occurrences : 1;
      const diff = formatDiff(old_string, new_string, 30);
      return okResult(`已编辑 ${abs}（替换 ${replaced} 处）\n${diff}`);
    } catch (err) {
      return errResult(`编辑失败 ${abs}：${err instanceof Error ? err.message : String(err)}`);
    }
  },
  formatSummary: ({ file_path, replace_all }) => (replace_all ? `${file_path} (全部替换)` : file_path),
  getPaths: ({ file_path }) => [file_path],
});
