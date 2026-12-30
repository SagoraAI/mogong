import type { McpCallResult, McpPromptInfo, McpResourceInfo, McpToolInfo } from './client.js';

/** MCP 方法未实现（-32601 / method not found） */
export function isMethodNotFound(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /method not found|not found|-32601/i.test(msg) && !/tool/i.test(msg);
}

export function parseToolsResult(res: any): { tools: McpToolInfo[]; nextCursor?: string } {
  const tools: McpToolInfo[] = [];
  const list: unknown[] = Array.isArray(res?.tools) ? res.tools : [];
  for (const raw of list) {
    const t = raw as Record<string, any>;
    if (!t || typeof t.name !== 'string') continue;
    tools.push({
      name: t.name,
      description: typeof t.description === 'string' ? t.description : undefined,
      inputSchema:
        t.inputSchema && typeof t.inputSchema === 'object' && !Array.isArray(t.inputSchema)
          ? (t.inputSchema as Record<string, unknown>)
          : { type: 'object', properties: {} },
      readOnlyHint: Boolean(t.annotations?.readOnlyHint),
    });
  }
  return {
    tools,
    nextCursor: typeof res?.nextCursor === 'string' && res.nextCursor ? res.nextCursor : undefined,
  };
}

export function parseCallToolResult(res: any): McpCallResult {
  const parts: string[] = [];
  if (Array.isArray(res?.content)) {
    for (const raw of res.content) {
      const item = raw as Record<string, any>;
      if (!item || typeof item !== 'object') continue;
      if (item.type === 'text' && typeof item.text === 'string') parts.push(item.text);
      else if (item.type === 'image') parts.push(`[image: ${item.mimeType ?? 'unknown'}]`);
      else if (item.type === 'resource' && item.resource) {
        parts.push(
          typeof item.resource.text === 'string' ? item.resource.text : `[resource: ${item.resource.uri ?? ''}]`,
        );
      } else parts.push(JSON.stringify(item));
    }
  }
  if (parts.length === 0 && res?.structuredContent !== undefined) {
    parts.push(JSON.stringify(res.structuredContent));
  }
  return { content: parts.join('\n') || '(空结果)', isError: Boolean(res?.isError) };
}

export function parseResourcesResult(res: any): { resources: McpResourceInfo[]; nextCursor?: string } {
  const resources: McpResourceInfo[] = [];
  const list: unknown[] = Array.isArray(res?.resources) ? res.resources : [];
  for (const raw of list) {
    const r = raw as Record<string, any>;
    if (!r || typeof r.uri !== 'string') continue;
    resources.push({
      uri: r.uri,
      name: typeof r.name === 'string' ? r.name : undefined,
      description: typeof r.description === 'string' ? r.description : undefined,
      mimeType: typeof r.mimeType === 'string' ? r.mimeType : undefined,
    });
  }
  return {
    resources,
    nextCursor: typeof res?.nextCursor === 'string' && res.nextCursor ? res.nextCursor : undefined,
  };
}

export function parsePromptsResult(res: any): { prompts: McpPromptInfo[]; nextCursor?: string } {
  const prompts: McpPromptInfo[] = [];
  const list: unknown[] = Array.isArray(res?.prompts) ? res.prompts : [];
  for (const raw of list) {
    const p = raw as Record<string, any>;
    if (!p || typeof p.name !== 'string') continue;
    const args: Array<{ name: string; description?: string; required?: boolean }> = [];
    if (Array.isArray(p.arguments)) {
      for (const a of p.arguments) {
        if (a && typeof a.name === 'string') {
          args.push({
            name: a.name,
            description: typeof a.description === 'string' ? a.description : undefined,
            required: Boolean(a.required),
          });
        }
      }
    }
    prompts.push({
      name: p.name,
      description: typeof p.description === 'string' ? p.description : undefined,
      arguments: args,
    });
  }
  return {
    prompts,
    nextCursor: typeof res?.nextCursor === 'string' && res.nextCursor ? res.nextCursor : undefined,
  };
}

/** 把 prompts/get 返回的 messages 渲染为纯文本 */
export function formatPromptResult(res: any): string {
  const parts: string[] = [];
  if (Array.isArray(res?.messages)) {
    for (const raw of res.messages) {
      const msg = raw as Record<string, any>;
      if (!msg || typeof msg !== 'object') continue;
      const role = typeof msg.role === 'string' ? msg.role : 'user';
      const content = msg.content;
      let text = '';
      if (typeof content === 'string') text = content;
      else if (content && typeof content === 'object') {
        if (content.type === 'text' && typeof content.text === 'string') text = content.text;
        else if (content.type === 'resource' && content.resource) {
          text =
            typeof content.resource.text === 'string'
              ? content.resource.text
              : `[resource: ${content.resource.uri ?? ''}]`;
        } else text = JSON.stringify(content);
      }
      if (text) parts.push(res.messages.length > 1 ? `[${role}]\n${text}` : text);
    }
  }
  if (parts.length === 0 && typeof res?.description === 'string') parts.push(res.description);
  return parts.join('\n\n') || '(空提示词)';
}

/** 资源读取结果（contents: [{uri, mimeType?, text?, blob?}]）格式化为文本 */
export function formatResourceResult(res: any): McpCallResult {
  const parts: string[] = [];
  if (Array.isArray(res?.contents)) {
    for (const raw of res.contents) {
      const c = raw as Record<string, any>;
      if (!c || typeof c !== 'object') continue;
      if (typeof c.text === 'string') parts.push(c.text);
      else if (typeof c.blob === 'string') {
        parts.push(
          `[binary resource: ${c.uri ?? ''} (${c.mimeType ?? 'application/octet-stream'}, base64 ${c.blob.length} chars)]`,
        );
      } else parts.push(JSON.stringify(c));
    }
  }
  return { content: parts.join('\n') || '(空资源)', isError: false };
}

/** 解析 "/prompt k=v k2=\"v 2\"" 形式的提示词参数 */
export function parsePromptArgs(input: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([A-Za-z0-9_-]+)=("([^"]*)"|'([^']*)'|(\S+))/g;
  for (let m = re.exec(input); m !== null; m = re.exec(input)) {
    const key = m[1]!;
    const value = m[3] ?? m[4] ?? m[5] ?? '';
    out[key] = value;
  }
  return out;
}
