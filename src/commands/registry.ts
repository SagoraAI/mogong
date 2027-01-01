import fs from 'node:fs';
import path from 'node:path';
import { cacheHitRatio, estimateCost, formatMoney, pricingCurrency } from '../agent/cost.js';
import { appendProjectMemory } from '../agent/memory.js';
import type { AgentRuntime, CompactionReport } from '../agent/runtime.js';
import { canonicalProviderName, PROVIDER_PRESETS } from '../config/presets.js';
import { mogongHome, type Settings } from '../config/settings.js';
import { textOf } from '../core/messages.js';
import { formatModelLabel } from '../core/model-label.js';
import { t } from '../i18n.js';
import { pluginContributionDirs } from '../plugins/registry.js';
import { copyToClipboard } from '../utils/clipboard.js';
import { parseFrontmatter } from '../utils/frontmatter.js';

export interface SlashCommandContext {
  runtime: AgentRuntime;
  cwd: string;
  settings: Settings;
  /** 完整输入（含 /name） */
  raw: string;
  /** 命令参数部分 */
  args: string;
}

export type CommandAction = 'none' | 'clear' | 'exit';

export interface CommandResult {
  /** 打印一条系统消息 */
  output?: string;
  /** 界面动作：clear = 清屏并清空历史显示；exit = 退出 */
  action?: CommandAction;
  /** 作为普通提示词交给 Agent 执行（自定义命令与 /init 用） */
  prompt?: string;
}

export interface SlashCommand {
  name: string;
  description: string;
  usage?: string;
  source: 'builtin' | 'project' | 'user' | 'plugin' | 'mcp';
  handler(ctx: SlashCommandContext): Promise<CommandResult | undefined> | CommandResult | undefined;
}

export function parseSlashInput(text: string): { name: string; args: string } | null {
  const m = /^\/([A-Za-z0-9_-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!m) return null;
  return { name: m[1]!, args: (m[2] ?? '').trim() };
}

const INIT_PROMPT = [
  '请分析这个代码库的结构、技术栈、构建与测试命令、代码风格与重要约定，',
  '然后在项目根目录创建或更新 MOGONG.md 文件（使用 Write 工具；如已存在先 Read 再补充，不要覆盖无关内容）。',
  '内容要简洁、对后续开发有指导意义。完成后用一两句话总结。',
].join('');

function isKnownProvider(name: string, settings: Settings): boolean {
  const canonical = canonicalProviderName(name);
  return Boolean(PROVIDER_PRESETS[canonical]) || Boolean(settings.providers?.[name]);
}

function formatTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 加载自定义命令：~/.mogong/commands/*.md 与 <cwd>/.mogong/commands/*.md（同名项目优先） */
export function loadCustomCommands(cwd: string): SlashCommand[] {
  const dirs: Array<{ dir: string; source: SlashCommand['source'] }> = [
    ...pluginContributionDirs(cwd, 'commands').map((dir) => ({ dir, source: 'plugin' as const })),
    { dir: path.join(mogongHome(), 'commands'), source: 'user' },
    { dir: path.join(cwd, '.mogong', 'commands'), source: 'project' },
  ];
  const map = new Map<string, SlashCommand>();
  for (const { dir, source } of dirs) {
    let entries: string[];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const file of entries.sort()) {
      if (!file.endsWith('.md')) continue;
      const name = file.slice(0, -3);
      if (!/^[A-Za-z0-9_-]+$/.test(name)) continue;
      try {
        const text = fs.readFileSync(path.join(dir, file), 'utf8');
        const { meta, body } = parseFrontmatter(text);
        if (!body) continue;
        const where = source === 'project' ? '.mogong/commands' : source === 'user' ? '~/.mogong/commands' : 'plugin';
        const description = meta.description || `自定义命令（${where}/${file}）`;
        map.set(name, {
          name,
          description,
          source,
          usage: meta['argument-hint'],
          handler: (ctx) => ({ prompt: body.replaceAll('$ARGUMENTS', ctx.args) }),
        });
      } catch {
        /* 跳过无法读取的命令文件 */
      }
    }
  }
  return [...map.values()];
}

export function builtinCommands(): SlashCommand[] {
  return [
    {
      name: 'help',
      description: '列出全部命令',
      source: 'builtin',
      handler(ctx) {
        const commands = listCommands(ctx.cwd);
        const lines = [t('tui.helpHeader')];
        for (const c of commands) {
          const suffix =
            c.source === 'builtin'
              ? ''
              : c.source === 'mcp'
                ? '（MCP）'
                : t('tui.customSuffix', {
                    kind:
                      c.source === 'project'
                        ? t('tui.kindProject')
                        : c.source === 'user'
                          ? t('tui.kindUser')
                          : t('tui.kindPlugin'),
                  });
          lines.push(`  /${c.name}${c.usage ? ` ${c.usage}` : ''} — ${c.description}${suffix}`);
        }
        lines.push('', t('tui.helpShortcuts'));
        return { output: lines.join('\n') };
      },
    },
    {
      name: 'clear',
      description: '清空当前对话，开始新会话',
      source: 'builtin',
      handler(ctx) {
        ctx.runtime.reset();
        return { action: 'clear', output: `已清空对话，开始新会话 ${ctx.runtime.sessionId}。` };
      },
    },
    {
      name: 'compact',
      description: '立即压缩上下文（可带摘要侧重说明）',
      usage: '[指示]',
      source: 'builtin',
      async handler(ctx) {
        let report: CompactionReport | null;
        try {
          report = await ctx.runtime.compact(ctx.args || undefined);
        } catch (err) {
          return { output: `压缩失败：${err instanceof Error ? err.message : String(err)}` };
        }
        if (!report) return { output: '对话太短，无需压缩。' };
        return {
          output: `已压缩历史：丢弃 ${report.dropped} 条消息，保留 ${report.kept} 条消息 + 摘要（${report.summary.length} 字）。`,
        };
      },
    },
    {
      name: 'model',
      description: '选择或切换模型（/model 打开选择列表，/model <model> 或 /model default 直接切换）',
      usage: '[model | default | provider/model]',
      source: 'builtin',
      handler(ctx) {
        const rt = ctx.runtime;
        const arg = ctx.args.trim();
        if (!arg) {
          const lines = [
            `当前模型：${rt.providerName}/${formatModelLabel(rt.model, rt.contextWindow, rt.modelAlias)}（上下文窗口 ${rt.contextWindow}，maxTokens ${rt.maxTokens}）`,
          ];
          const models = rt.profile.models ?? [];
          if (models.length > 0) lines.push(`该 provider 可选模型：${models.join(', ')}`);
          lines.push('切换用法：/model <model>  或  /model <provider>/<model>；/model default 恢复默认模型');
          lines.push(`可用预设 provider：${Object.keys(PROVIDER_PRESETS).join(', ')}`);
          return { output: lines.join('\n') };
        }
        let provider: string | undefined;
        let model: string | undefined = arg;
        const slash = arg.indexOf('/');
        if (slash > 0) {
          const head = arg.slice(0, slash);
          const tail = arg.slice(slash + 1);
          if (isKnownProvider(head, ctx.settings) && tail) {
            provider = head;
            model = tail;
          }
        }
        try {
          const resolved = rt.switchModel(provider, model);
          return {
            output: `已切换到 ${resolved.providerName}/${formatModelLabel(resolved.model, resolved.contextWindow, resolved.modelAlias)}（上下文窗口 ${resolved.contextWindow}，maxTokens ${resolved.maxTokens}）。`,
          };
        } catch (err) {
          return { output: `切换失败：${err instanceof Error ? err.message : String(err)}` };
        }
      },
    },
    {
      name: 'sessions',
      description: '列出当前目录的历史会话',
      source: 'builtin',
      handler(ctx) {
        const list = ctx.runtime.listSessions();
        if (list.length === 0) return { output: '当前目录还没有历史会话。' };
        const lines = [`历史会话（当前目录，共 ${list.length} 个）：`];
        for (const s of list.slice(0, 15)) {
          lines.push(
            `  ${s.sessionId}  ${formatTime(s.updatedAt)}  ${String(s.messageCount).padStart(3)} 条  [${s.model || '-'}]  ${s.preview || '(空)'}`,
          );
        }
        lines.push('', '恢复：/resume <id 前缀> 或 /resume latest');
        return { output: lines.join('\n') };
      },
    },
    {
      name: 'resume',
      description: '恢复指定会话（latest 或 id 前缀）',
      usage: '[id | latest]',
      source: 'builtin',
      handler(ctx) {
        const id = ctx.args.trim();
        if (!id) return { output: '用法：/resume <会话 id 前缀 | latest>（用 /sessions 查看列表）' };
        const file = ctx.runtime.findSession(id);
        if (!file) return { output: `找不到会话 "${id}"。用 /sessions 查看可用会话。` };
        try {
          const res = ctx.runtime.loadSession(file);
          return {
            action: 'clear',
            output: `已恢复会话 ${res.meta.sessionId}（${res.messageCount} 条消息）。`,
          };
        } catch (err) {
          return { output: `恢复失败：${err instanceof Error ? err.message : String(err)}` };
        }
      },
    },
    {
      name: 'permissions',
      description: '显示权限模式与生效规则',
      source: 'builtin',
      handler(ctx) {
        const rules = ctx.runtime.permissions.getRules();
        const lines = [`权限模式：${ctx.runtime.permissions.mode}`, '', '生效规则：'];
        if (rules.length === 0) lines.push('  （无配置规则，按默认模式行为执行）');
        for (const r of rules) lines.push(`  [${r.behavior}] ${r.raw}  (来源: ${r.source})`);
        lines.push(
          '',
          '模式说明：default=只读自动放行，其余需审批；acceptEdits=自动放行 Edit/Write；plan=只读；bypassPermissions=除硬拒绝外全部放行。',
        );
        return { output: lines.join('\n') };
      },
    },
    {
      name: 'cost',
      description: '显示累计 token 用量、估算费用与上下文占用',
      source: 'builtin',
      handler(ctx) {
        const rt = ctx.runtime;
        const u = rt.usage;
        const cost = estimateCost(rt.model, u);
        const est = rt.contextEstimate();
        const hit = u.cacheReadTokens
          ? `，缓存命中 ${u.cacheReadTokens}（${(cacheHitRatio(u) * 100).toFixed(1)}%）`
          : '';
        const lines = [
          `累计用量：输入 ${u.inputTokens} tokens，输出 ${u.outputTokens} tokens${hit}`,
          cost !== undefined
            ? `估算费用：约 ${formatMoney(cost, pricingCurrency(rt.model))}（模型 ${rt.model}，参考单价表，仅供参考）`
            : `估算费用：模型 ${rt.model} 未收录单价，仅显示 token 数`,
          `上下文占用：约 ${est.tokens} / ${est.window} tokens（${(est.ratio * 100).toFixed(1)}%）`,
        ];
        return { output: lines.join('\n') };
      },
    },
    {
      name: 'copy',
      description: '复制最后一条助手回复到剪贴板（可选 n 指定倒数第 n 条）',
      usage: '[n]',
      source: 'builtin',
      handler(ctx) {
        const raw = ctx.args.trim();
        const n = raw === '' ? 1 : Number(raw);
        if (!Number.isInteger(n) || n < 1) return { output: '用法：/copy [n]（n 为倒数第 n 条助手回复，默认 1）' };
        const replies = ctx.runtime.history.filter((m) => m.role === 'assistant' && textOf(m).trim().length > 0);
        const target = replies[replies.length - n];
        if (!target) {
          return {
            output: n === 1 ? '没有可复制的助手回复。' : `没有倒数第 ${n} 条助手回复（共 ${replies.length} 条）。`,
          };
        }
        const text = textOf(target).trim();
        const chars = Array.from(text).length;
        try {
          const res = copyToClipboard(text);
          if (res.method === 'tmux-buffer') {
            return { output: `已复制 ${chars} 字符到 tmux 缓冲区（前缀 + ] 粘贴）。` };
          }
          return { output: `已复制 ${chars} 字符到剪贴板。` };
        } catch (err) {
          return { output: `复制失败：${err instanceof Error ? err.message : String(err)}` };
        }
      },
    },
    {
      name: 'remember',
      description: '把一条信息写入当前项目的跨会话记忆（MEMORY.md）',
      usage: '<内容>',
      source: 'builtin',
      handler(ctx) {
        const text = ctx.args.trim();
        if (!text) return { output: '用法：/remember <要长期记住的内容>' };
        const file = appendProjectMemory(ctx.cwd, text);
        return { output: `已记入项目记忆（${file}）：${text}` };
      },
    },
    {
      name: 'rewind',
      description: '回退会话到之前某条用户消息之前（默认上一条），并从历史中移除之后的消息',
      usage: '[n]',
      source: 'builtin',
      handler(ctx) {
        const raw = ctx.args.trim();
        const n = raw === '' ? 1 : Number(raw);
        if (!Number.isInteger(n) || n < 1) return { output: '用法：/rewind [n]（n 为回退的用户消息条数，默认 1）' };
        const res = ctx.runtime.rewind(n);
        if (!res) return { output: '没有可回退的用户消息。' };
        return { output: `已回退 ${res.removed} 条消息（剩余 ${res.kept} 条）。` };
      },
    },
    {
      name: 'init',
      description: '分析代码库并生成 MOGONG.md 项目记忆文件',
      source: 'builtin',
      handler() {
        return { prompt: INIT_PROMPT };
      },
    },
    {
      name: 'exit',
      description: '退出墨工',
      source: 'builtin',
      handler() {
        return { action: 'exit' };
      },
    },
  ];
}

let dynamicCommands: SlashCommand[] = [];

/** 注册运行时动态命令（例如 MCP prompts）；空数组即清空。同名内建命令优先。 */
export function registerDynamicCommands(commands: SlashCommand[]): void {
  dynamicCommands = [...commands];
}

export function listCommands(cwd: string): SlashCommand[] {
  const builtins = builtinCommands();
  const names = new Set(builtins.map((c) => c.name));
  const dynamics = dynamicCommands.filter((c) => !names.has(c.name));
  for (const d of dynamics) names.add(d.name);
  const customs = loadCustomCommands(cwd).filter((c) => !names.has(c.name));
  return [...builtins, ...dynamics, ...customs];
}

export interface MatchedSlashCommand {
  command: SlashCommand;
  args: string;
  raw: string;
}

/** 以 / 开头且第一段匹配已注册命令时才命中；否则返回 null（当普通提示处理） */
export function findSlashCommand(text: string, cwd: string): MatchedSlashCommand | null {
  const parsed = parseSlashInput(text);
  if (!parsed) return null;
  const command = listCommands(cwd).find((c) => c.name === parsed.name);
  if (!command) return null;
  return { command, args: parsed.args, raw: text };
}
