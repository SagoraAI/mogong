import path from 'node:path';
import type { SlashCommand } from '../commands/registry.js';
import type { McpServerConfig } from '../config/settings.js';
import { errorMessage } from '../core/errors.js';
import { errResult, type Tool, type ToolResult } from '../tools/types.js';
import { McpClient, type McpConnection, type McpPromptInfo, type McpResourceInfo, type McpToolInfo } from './client.js';
import { parsePromptArgs } from './common.js';
import { McpHttpClient } from './http-client.js';
import type { OAuthDeps } from './oauth.js';
import { McpSseClient } from './sse-client.js';

export interface McpServerStatus {
  name: string;
  connected: boolean;
  toolCount: number;
  resourceCount: number;
  promptCount: number;
  tools: McpToolInfo[];
  resources: McpResourceInfo[];
  prompts: McpPromptInfo[];
  error?: string;
}

export interface McpManagerDeps {
  /** 测试 / 自定义 OAuth 行为（授权回调、令牌目录等） */
  oauth?: OAuthDeps;
}

export function sanitizeMcpName(name: string): string {
  return name.replace(/[^A-Za-z0-9_-]/g, '_');
}

interface PromptContribution {
  serverName: string;
  client: McpConnection;
  info: McpPromptInfo;
}

/** 管理多个 MCP server 的连接，并把它们的工具 / 资源 / 提示词桥接成 Tool 与 Slash 命令 */
export class McpManager {
  private readonly clients = new Map<string, McpConnection>();
  private readonly serverTools = new Map<string, McpToolInfo[]>();
  private readonly serverResources = new Map<string, McpResourceInfo[]>();
  private readonly serverPrompts = new Map<string, McpPromptInfo[]>();
  private readonly errors = new Map<string, string>();
  private readonly createdTools: Tool[] = [];
  private readonly createdCommands: SlashCommand[] = [];

  static async start(
    servers: Record<string, McpServerConfig>,
    cwd: string,
    deps: McpManagerDeps = {},
  ): Promise<{ manager: McpManager; warnings: string[] }> {
    const manager = new McpManager();
    const warnings: string[] = [];
    const entries = Object.entries(servers ?? {}).filter(([, cfg]) => {
      if (!cfg || cfg.disabled) return false;
      if (cfg.type === 'http' || cfg.type === 'sse' || (!cfg.command && cfg.url)) {
        return typeof cfg.url === 'string' && cfg.url.trim() !== '';
      }
      return typeof cfg.command === 'string' && cfg.command.trim() !== '';
    });

    await Promise.all(
      entries.map(async ([name, cfg]) => {
        let client: McpConnection;
        if (cfg.type === 'sse') {
          client = new McpSseClient(
            name,
            { url: cfg.url!, headers: cfg.headers, timeoutMs: cfg.timeoutMs, oauth: cfg.oauth },
            undefined,
            deps.oauth,
          );
        } else if (cfg.type === 'http' || (!cfg.command && cfg.url)) {
          client = new McpHttpClient(
            name,
            { url: cfg.url!, headers: cfg.headers, timeoutMs: cfg.timeoutMs, oauth: cfg.oauth },
            undefined,
            deps.oauth,
          );
        } else {
          const resolvedCfg: McpServerConfig = {
            ...cfg,
            command: cfg.command!,
            cwd: cfg.cwd ? path.resolve(cwd, cfg.cwd) : cwd,
          };
          client = new McpClient(name, resolvedCfg);
        }
        manager.clients.set(name, client);
        try {
          await client.connect();
          const tools = await client.listTools();
          manager.serverTools.set(name, tools);
          for (const info of tools) {
            manager.createdTools.push(manager.buildTool(name, client, info));
          }
          // resources / prompts 为可选能力：unsupported 时静默忽略
          let resources: McpResourceInfo[] = [];
          try {
            resources = (await client.listResources?.()) ?? [];
          } catch {
            resources = [];
          }
          manager.serverResources.set(name, resources);
          if (resources.length > 0) manager.createdTools.push(manager.buildResourceTool(name, client, resources));
          let prompts: McpPromptInfo[] = [];
          try {
            prompts = (await client.listPrompts?.()) ?? [];
          } catch {
            prompts = [];
          }
          manager.serverPrompts.set(name, prompts);
        } catch (err) {
          const msg = client.error || errorMessage(err);
          manager.errors.set(name, msg);
          warnings.push(`MCP server "${name}" 启动失败：${msg}`);
          await client.close().catch(() => {});
        }
      }),
    );

    manager.buildPromptCommands();
    return { manager, warnings };
  }

  get tools(): Tool[] {
    return this.createdTools;
  }

  /** 由 MCP prompts 生成的 slash 命令（供 CLI 注册到命令表） */
  get commands(): SlashCommand[] {
    return this.createdCommands;
  }

  status(): McpServerStatus[] {
    return [...this.clients.keys()].sort().map((name) => {
      const client = this.clients.get(name)!;
      const tools = this.serverTools.get(name) ?? [];
      const resources = this.serverResources.get(name) ?? [];
      const prompts = this.serverPrompts.get(name) ?? [];
      return {
        name,
        connected: client.connected,
        toolCount: tools.length,
        resourceCount: resources.length,
        promptCount: prompts.length,
        tools,
        resources,
        prompts,
        error: this.errors.get(name),
      };
    });
  }

  async close(): Promise<void> {
    await Promise.all([...this.clients.values()].map((c) => c.close().catch(() => {})));
  }

  private buildPromptCommands(): void {
    const contributions: PromptContribution[] = [];
    for (const [serverName, client] of this.clients) {
      if (!client.connected) continue;
      for (const info of this.serverPrompts.get(serverName) ?? []) {
        contributions.push({ serverName, client, info });
      }
    }
    const usedNames = new Set<string>();
    for (const { serverName, client, info } of contributions) {
      let base = sanitizeMcpName(info.name);
      if (!base) base = 'prompt';
      let name = base;
      if (usedNames.has(name)) name = `${sanitizeMcpName(serverName)}_${base}`;
      let n = 2;
      while (usedNames.has(name)) name = `${sanitizeMcpName(serverName)}_${base}_${n++}`;
      usedNames.add(name);
      const args = info.arguments ?? [];
      const usage = args.map((a) => (a.required ? `<${a.name}>` : `[${a.name}]`)).join(' ');
      const argHint =
        args.length > 0
          ? ` 参数：${args.map((a) => `${a.name}${a.required ? '(必填)' : ''}`).join(', ')}（key=value 形式）`
          : '';
      this.createdCommands.push({
        name,
        description: `[MCP ${serverName}] ${info.description ?? info.name}${argHint}`,
        ...(usage ? { usage } : {}),
        source: 'mcp',
        async handler(ctx) {
          const parsed = parsePromptArgs(ctx.args);
          if (args.length > 0) {
            if (Object.keys(parsed).length === 0 && ctx.args.trim() !== '') {
              if (args.length === 1) parsed[args[0]!.name] = ctx.args.trim();
              else {
                return { output: `用法：/${name} ${usage}（以 key=value 形式提供参数）` };
              }
            }
            const missing = args.filter((a) => a.required && !(a.name in parsed)).map((a) => a.name);
            if (missing.length > 0) {
              return { output: `缺少必要参数：${missing.join(', ')}。用法：/${name} ${usage}` };
            }
          }
          try {
            const text = await client.getPrompt!(info.name, parsed);
            return { prompt: text };
          } catch (err) {
            return { output: `MCP 提示词调用失败（${serverName}/${info.name}）：${errorMessage(err)}` };
          }
        },
      });
    }
  }

  private buildTool(serverName: string, client: McpConnection, info: McpToolInfo): Tool {
    const fullName = `mcp__${sanitizeMcpName(serverName)}__${sanitizeMcpName(info.name)}`;
    const description = `[MCP ${serverName}] ${info.description ?? info.name}`.slice(0, 2000);
    const inputSchema =
      info.inputSchema && typeof info.inputSchema === 'object' ? info.inputSchema : { type: 'object', properties: {} };

    return {
      name: fullName,
      description,
      inputSchema,
      readOnly: Boolean(info.readOnlyHint),
      concurrencySafe: Boolean(info.readOnlyHint),
      validate(input: unknown) {
        if (input === null || typeof input !== 'object' || Array.isArray(input)) {
          return { ok: false, error: 'InputValidationError: 参数必须是 JSON 对象' };
        }
        return { ok: true, value: input };
      },
      async execute(input: Record<string, unknown>): Promise<ToolResult> {
        try {
          const res = await client.callTool(info.name, input ?? {});
          return { content: res.content, isError: res.isError };
        } catch (err) {
          return { content: `MCP 工具调用失败（${serverName}/${info.name}）：${errorMessage(err)}`, isError: true };
        }
      },
      formatSummary(input: unknown) {
        try {
          const s = JSON.stringify(input ?? {});
          return `${serverName}/${info.name} ${s.length > 80 ? `${s.slice(0, 77)}…` : s}`;
        } catch {
          return `${serverName}/${info.name}`;
        }
      },
    };
  }

  private buildResourceTool(serverName: string, client: McpConnection, resources: McpResourceInfo[]): Tool {
    const fullName = `mcp__${sanitizeMcpName(serverName)}__read_resource`;
    const lines = resources.map((r) => {
      const label = r.name && r.name !== r.uri ? ` (${r.name})` : '';
      const desc = r.description ? ` — ${r.description.split('\n')[0]}` : '';
      return `- ${r.uri}${label}${desc}`;
    });
    const listing = lines.join('\n');
    const truncated = listing.length > 3000 ? `${listing.slice(0, 3000)}\n…（更多资源请查看 mogong mcp）` : listing;
    const uriSet = new Set(resources.map((r) => r.uri));
    return {
      name: fullName,
      description: `[MCP ${serverName}] 读取资源内容。可用资源：\n${truncated}`,
      inputSchema: {
        type: 'object',
        properties: { uri: { type: 'string', description: '资源 URI（必须是服务端列出的资源之一）' } },
        required: ['uri'],
      },
      readOnly: true,
      concurrencySafe: true,
      validate(input: unknown) {
        const obj = input as Record<string, unknown> | null;
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
          return { ok: false, error: 'InputValidationError: 参数必须是 JSON 对象' };
        }
        if (typeof obj.uri !== 'string' || obj.uri.trim() === '') {
          return { ok: false, error: 'InputValidationError: uri 必须是非空字符串' };
        }
        if (!uriSet.has(obj.uri)) {
          return { ok: false, error: `未知资源 URI "${obj.uri}"。可用：${resources.map((r) => r.uri).join(', ')}` };
        }
        return { ok: true, value: { uri: obj.uri } };
      },
      async execute(input: { uri: string }): Promise<ToolResult> {
        try {
          const res = await client.readResource!(input.uri);
          return { content: res.content, isError: res.isError };
        } catch (err) {
          return errResult(`MCP 资源读取失败（${serverName} ${input.uri}）：${errorMessage(err)}`);
        }
      },
      formatSummary(input: unknown) {
        const uri = (input as { uri?: unknown } | null)?.uri;
        return `${serverName}/read_resource ${typeof uri === 'string' ? uri : ''}`.trim();
      },
      getResource(input: unknown) {
        const uri = (input as { uri?: unknown } | null)?.uri;
        return typeof uri === 'string' ? uri : undefined;
      },
    };
  }
}
