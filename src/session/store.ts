import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { mogongHome } from '../config/settings.js';
import { errorMessage } from '../core/errors.js';
import { compactedSummaryMessage, textOf } from '../core/messages.js';
import type { ContentBlock, Message, Role, Usage } from '../core/types.js';
import { addUsage, emptyUsage } from '../core/types.js';

export interface SessionMeta {
  sessionId: string;
  cwd: string;
  provider: string;
  model: string;
  createdAt: string;
}

export type SessionEntry =
  | ({ type: 'meta' } & SessionMeta)
  | { type: 'message'; role: Role; content: ContentBlock[]; usage?: Usage; timestamp: string }
  | { type: 'compact'; summary: string; kept: Message[]; dropped: number; timestamp: string }
  | { type: 'rewind'; kept: Message[]; timestamp: string }
  | { type: 'usage'; usage: Usage; timestamp: string };

export interface SessionState {
  meta?: SessionMeta;
  messages: Message[];
  usage: Usage;
}

export interface SessionSummaryInfo {
  sessionId: string;
  filePath: string;
  updatedAt: number;
  createdAt?: string;
  provider?: string;
  model?: string;
  preview: string;
  messageCount: number;
}

// ---------------------------------------------------------------------------
// 路径与 ID
// ---------------------------------------------------------------------------

export function projectKey(cwd: string): string {
  let real = cwd;
  try {
    real = fs.realpathSync(cwd);
  } catch {
    real = path.resolve(cwd);
  }
  const hash = crypto.createHash('sha1').update(real).digest('hex').slice(0, 8);
  const base = path.basename(real).replace(/[^A-Za-z0-9._-]/g, '_') || 'root';
  return `${base}-${hash}`;
}

export function projectSessionsDir(cwd: string): string {
  return path.join(mogongHome(), 'projects', projectKey(cwd));
}

export function newSessionId(): string {
  const time = Date.now().toString(36);
  const rand = crypto.randomBytes(3).toString('hex');
  return `${time}${rand}`;
}

// ---------------------------------------------------------------------------
// 读取与重放
// ---------------------------------------------------------------------------

export function readSessionFile(filePath: string): SessionState {
  const state: SessionState = { messages: [], usage: emptyUsage() };
  let text: string;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch {
    return state;
  }
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let entry: any;
    try {
      entry = JSON.parse(trimmed);
    } catch {
      continue; // 崩溃损坏的行直接跳过
    }
    if (!entry || typeof entry !== 'object') continue;
    if (entry.type === 'meta') {
      state.meta = {
        sessionId: String(entry.sessionId ?? ''),
        cwd: String(entry.cwd ?? ''),
        provider: String(entry.provider ?? ''),
        model: String(entry.model ?? ''),
        createdAt: String(entry.createdAt ?? ''),
      };
    } else if (entry.type === 'message') {
      if (entry.role === 'user' || entry.role === 'assistant') {
        state.messages.push({ role: entry.role, content: Array.isArray(entry.content) ? entry.content : [] });
        if (entry.usage) state.usage = addUsage(state.usage, entry.usage as Usage);
      }
    } else if (entry.type === 'compact') {
      const kept: Message[] = Array.isArray(entry.kept) ? entry.kept : [];
      state.messages = [compactedSummaryMessage(String(entry.summary ?? '')), ...kept];
    } else if (entry.type === 'rewind') {
      state.messages = Array.isArray(entry.kept) ? entry.kept : [];
    } else if (entry.type === 'usage' && entry.usage) {
      state.usage = addUsage(state.usage, entry.usage as Usage);
    }
  }
  return state;
}

export function listSessionFiles(cwd: string): SessionSummaryInfo[] {
  const dir = projectSessionsDir(cwd);
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out: SessionSummaryInfo[] = [];
  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue;
    const filePath = path.join(dir, name);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
    } catch {
      continue;
    }
    const state = readSessionFile(filePath);
    const firstUser = state.messages.find((m) => m.role === 'user');
    let preview = firstUser ? textOf(firstUser).replace(/\s+/g, ' ').trim() : '';
    if (preview.length > 80) preview = `${preview.slice(0, 77)}…`;
    out.push({
      sessionId: state.meta?.sessionId ?? name.replace(/\.jsonl$/, ''),
      filePath,
      updatedAt: stat.mtimeMs,
      createdAt: state.meta?.createdAt,
      provider: state.meta?.provider,
      model: state.meta?.model,
      preview,
      messageCount: state.messages.length,
    });
  }
  out.sort((a, b) => b.updatedAt - a.updatedAt);
  return out;
}

/** 按 id、id 前缀或 "latest" 查找会话文件；也接受直接路径 */
export function findSessionFile(cwd: string, idOrPrefix: string): string | undefined {
  const list = listSessionFiles(cwd);
  if (idOrPrefix === 'latest') return list[0]?.filePath;
  const hit = list.find((s) => s.sessionId === idOrPrefix) ?? list.find((s) => s.sessionId.startsWith(idOrPrefix));
  if (hit) return hit.filePath;
  const asPath = path.resolve(idOrPrefix);
  if (fs.existsSync(asPath) && fs.statSync(asPath).isFile()) return asPath;
  return undefined;
}

// ---------------------------------------------------------------------------
// 会话存储（追加式 JSONL）
// ---------------------------------------------------------------------------

export class SessionStore {
  readonly filePath: string;
  meta: SessionMeta;

  private constructor(filePath: string, meta: SessionMeta) {
    this.filePath = filePath;
    this.meta = meta;
  }

  get sessionId(): string {
    return this.meta.sessionId;
  }

  /**
   * 新建会话文件。`id` 可指定会话 id（ACP 等外部协议用它作为对外标识）；
   * 只接受 `[A-Za-z0-9_-]`，不合法时回退到随机 id。
   */
  static create(cwd: string, provider: string, model: string, id?: string): SessionStore {
    const sessionId = id && /^[A-Za-z0-9_-]+$/.test(id) ? id : newSessionId();
    const dir = projectSessionsDir(cwd);
    fs.mkdirSync(dir, { recursive: true });
    const filePath = path.join(dir, `${sessionId}.jsonl`);
    const meta: SessionMeta = { sessionId, cwd, provider, model, createdAt: new Date().toISOString() };
    const store = new SessionStore(filePath, meta);
    store.appendRaw({ type: 'meta', ...meta });
    return store;
  }

  static open(filePath: string): SessionStore {
    const state = readSessionFile(filePath);
    const id = state.meta?.sessionId || path.basename(filePath).replace(/\.jsonl$/, '');
    const meta: SessionMeta = state.meta ?? {
      sessionId: id,
      cwd: process.cwd(),
      provider: '',
      model: '',
      createdAt: new Date().toISOString(),
    };
    return new SessionStore(filePath, meta);
  }

  private appendRaw(entry: unknown): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, 'utf8');
    } catch (err) {
      // 会话落盘失败不应中断对话
      console.error(`[mogong] 写入会话日志失败：${errorMessage(err)}`);
    }
  }

  appendMessage(message: Message, usage?: Usage): void {
    const entry: Record<string, unknown> = {
      type: 'message',
      role: message.role,
      content: message.content,
      timestamp: new Date().toISOString(),
    };
    if (usage) entry.usage = usage;
    this.appendRaw(entry);
  }

  appendCompact(summary: string, kept: Message[], dropped: number): void {
    this.appendRaw({ type: 'compact', summary, kept, dropped, timestamp: new Date().toISOString() });
  }

  appendRewind(kept: Message[]): void {
    this.appendRaw({ type: 'rewind', kept, timestamp: new Date().toISOString() });
  }

  appendUsage(usage: Usage): void {
    this.appendRaw({ type: 'usage', usage, timestamp: new Date().toISOString() });
  }

  loadState(): SessionState {
    return readSessionFile(this.filePath);
  }
}
