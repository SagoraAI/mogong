import path from 'node:path';

export interface FileStamp {
  mtimeMs: number;
  size: number;
}

/**
 * 记录本会话内各文件的读取状态：
 * - Edit 工具要求文件先被 Read 过
 * - 读取后文件被外部修改（mtime/大小变化）时拒绝编辑并提示重新读取
 */
export class FileStateTracker {
  private readonly reads = new Map<string, FileStamp>();

  private key(filePath: string): string {
    return path.resolve(filePath);
  }

  markRead(filePath: string, stat: FileStamp): void {
    this.reads.set(this.key(filePath), { mtimeMs: stat.mtimeMs, size: stat.size });
  }

  markWritten(filePath: string, stat: FileStamp): void {
    this.reads.set(this.key(filePath), { mtimeMs: stat.mtimeMs, size: stat.size });
  }

  get(filePath: string): FileStamp | undefined {
    const v = this.reads.get(this.key(filePath));
    return v ? { ...v } : undefined;
  }

  hasBeenRead(filePath: string): boolean {
    return this.reads.has(this.key(filePath));
  }

  clear(): void {
    this.reads.clear();
  }
}
