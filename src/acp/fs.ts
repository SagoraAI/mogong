import fs from 'node:fs';
import { z } from 'zod';
import { errorMessage } from '../core/errors.js';
import { resolveInputPath } from '../tools/paths.js';
import { defineTool, errResult, okResult, type Tool, type ToolResult } from '../tools/types.js';

const MAX_LINE_CHARS = 2000;
const DEFAULT_LIMIT = 1500;

export interface ClientFsReadParams {
  sessionId: string;
  path: string;
  /** 从第几行开始读（1 基） */
  line?: number;
  /** 最多读多少行 */
  limit?: number;
}

/**
 * 客户端文件系统桥：把 ACP 的 fs/* 客户端方法抽象出来，
 * 让 Read / Write 工具在客户端（编辑器）的文件系统上读写，而不是在服务端本地。
 */
export interface ClientFsBridge {
  /** fs/read_text_file，客户端返回 `{ content }` */
  readTextFile(params: ClientFsReadParams): Promise<{ content?: string }>;
  /** fs/write_text_file */
  writeTextFile(params: { sessionId: string; path: string; content: string }): Promise<void>;
}

/** 本地是否存在该文件（best effort：客户端文件系统可能不在本机） */
function localStat(abs: string): fs.Stats | undefined {
  try {
    return fs.statSync(abs);
  } catch {
    return undefined;
  }
}

/**
 * 走客户端文件系统的 Read 工具：名字与输入 schema 与本地 Read 一致（模型无需感知），
 * 只是内容来自 `fs/read_text_file`。行号 / 截断 / 摘要格式与本地 Read 保持一致，
 * 并尽量在本地 FileStateTracker 里登记读取（同一台机器上后续 Edit 仍可用）。
 */
export function createClientFsReadTool(bridge: ClientFsBridge, sessionId: string): Tool {
  const schema = z.object({
    file_path: z.string().describe('要读取的文件路径（绝对路径，或相对当前工作目录的路径）'),
    offset: z.number().int().min(1).optional().describe('从第几行开始读取（1 基），默认 1'),
    limit: z.number().int().min(1).max(20000).optional().describe('最多读取多少行，默认 1500'),
  });

  return defineTool({
    name: 'Read',
    description:
      '读取文件内容，返回带行号的文本（每行格式：行号 + 制表符 + 内容）。默认最多读取 1500 行，可用 offset/limit 分段读取；超长行会被截断。修改已有文件前必须先用本工具读取。',
    schema,
    readOnly: true,
    async execute({ file_path, offset, limit }, ctx): Promise<ToolResult> {
      const abs = resolveInputPath(file_path, ctx.cwd);
      const start = Math.max(1, offset ?? 1);
      const count = limit ?? DEFAULT_LIMIT;
      let text: string;
      try {
        const res = await bridge.readTextFile({
          sessionId,
          path: abs,
          ...(offset !== undefined ? { line: start } : {}),
          limit: count,
        });
        text = typeof res?.content === 'string' ? res.content : '';
      } catch (err) {
        return errResult(`无法读取文件 ${abs}：${errorMessage(err)}`);
      }
      const stat = localStat(abs);
      if (stat) ctx.fileState.markRead(abs, stat);
      if (text.length === 0) {
        return okResult(offset !== undefined && offset > 1 ? `(${abs} 从第 ${start} 行起没有内容)` : `(空文件 ${abs})`);
      }
      const lines = text.split(/\r?\n/);
      if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
      const out: string[] = [];
      for (let i = 0; i < lines.length; i++) {
        let line = lines[i] ?? '';
        if (line.length > MAX_LINE_CHARS) {
          line = `${line.slice(0, MAX_LINE_CHARS)}… [该行过长，已截断（原长 ${line.length} 字符）]`;
        }
        out.push(`${String(start + i).padStart(6, ' ')}\t${line}`);
      }
      // 客户端只返回所请求范围的内容，不知道文件总行数：读满 limit 行时提示可能还有更多
      if (lines.length >= count) {
        out.push('', `（已显示第 ${start}-${start + lines.length - 1} 行；可用 offset/limit 继续读取）`);
      }
      return okResult(out.join('\n'));
    },
    formatSummary: ({ file_path, offset, limit }) => {
      if (offset !== undefined || limit !== undefined) {
        return `${file_path} [${offset ?? 1}${limit !== undefined ? `+${limit}` : '+'}]`;
      }
      return file_path;
    },
    getPaths: ({ file_path }) => [file_path],
  });
}

/**
 * 走客户端文件系统的 Write 工具：名字与输入 schema 与本地 Write 一致，
 * 写入通过 `fs/write_text_file` 交给客户端完成（文件在客户端侧落盘，服务端本地不写）。
 */
export function createClientFsWriteTool(bridge: ClientFsBridge, sessionId: string): Tool {
  const schema = z.object({
    file_path: z.string().describe('要写入的文件路径（绝对路径，或相对当前工作目录的路径）'),
    content: z.string().describe('要写入的完整文件内容'),
  });

  return defineTool({
    name: 'Write',
    description:
      '写入文件：创建新文件或完整覆盖已有文件。对已有文件的局部修改应优先使用 Edit 工具；本工具适合新建文件或整体重写。',
    schema,
    readOnly: false,
    async execute({ file_path, content }, ctx): Promise<ToolResult> {
      const abs = resolveInputPath(file_path, ctx.cwd);
      const existed = localStat(abs)?.isFile() === true;
      try {
        await bridge.writeTextFile({ sessionId, path: abs, content });
      } catch (err) {
        return errResult(`写入失败 ${abs}：${errorMessage(err)}`);
      }
      const stat = localStat(abs);
      if (stat) ctx.fileState.markWritten(abs, stat);
      const bytes = Buffer.byteLength(content, 'utf8');
      const lineCount = content.length === 0 ? 0 : content.split('\n').length;
      return okResult(`${existed ? '已覆盖' : '已创建'} ${abs}（${bytes} 字节，${lineCount} 行）`);
    },
    formatSummary: ({ file_path, content }) => `${file_path} (${Buffer.byteLength(content, 'utf8')} 字节)`,
    getPaths: ({ file_path }) => [file_path],
  });
}
