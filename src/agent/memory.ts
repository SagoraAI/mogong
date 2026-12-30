import fs from 'node:fs';
import path from 'node:path';
import { mogongHome } from '../config/settings.js';
import { projectKey } from '../session/store.js';

/** 项目级跨会话记忆文件的位置：~/.mogong/projects/<key>/MEMORY.md */
export function projectMemoryPath(cwd: string, homeDir: string = mogongHome()): string {
  return path.join(homeDir, 'projects', projectKey(cwd), 'MEMORY.md');
}

export function loadProjectMemory(cwd: string, homeDir: string = mogongHome()): string | undefined {
  try {
    return fs.readFileSync(projectMemoryPath(cwd, homeDir), 'utf8');
  } catch {
    return undefined;
  }
}

/** 追加一条跨会话记忆（/remember），返回写入的文件路径 */
export function appendProjectMemory(cwd: string, text: string, homeDir: string = mogongHome()): string {
  const file = projectMemoryPath(cwd, homeDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const line = `- ${text.trim().replace(/\s+/g, ' ')} (${new Date().toISOString().slice(0, 10)})`;
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, `# Project memory\n\n${line}\n`, 'utf8');
  } else {
    fs.appendFileSync(file, `${line}\n`, 'utf8');
  }
  return file;
}
