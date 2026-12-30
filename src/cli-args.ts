import { isPermissionMode, PERMISSION_MODES, type PermissionMode } from './config/settings.js';
import { ConfigError } from './core/errors.js';
import { getLocale, t } from './i18n.js';

export interface CliArgs {
  prompt?: string;
  print: boolean;
  outputFormat: 'text' | 'json' | 'stream-json';
  model?: string;
  provider?: string;
  permissionMode?: PermissionMode;
  allowedTools: string[];
  disallowedTools: string[];
  continueSession: boolean;
  resumeFlag: boolean;
  /** resumeFlag 为 true 时：'' 表示最近会话，否则为 id/前缀 */
  resume?: string;
  maxTurns?: number;
  help: boolean;
  version: boolean;
  subcommand?: string;
  subArgs: string[];
}

const SUBCOMMANDS = ['sessions', 'config', 'mcp', 'plugin', 'acp'];

function splitList(value: string): string[] {
  return value
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    print: false,
    outputFormat: 'text',
    allowedTools: [],
    disallowedTools: [],
    continueSession: false,
    resumeFlag: false,
    help: false,
    version: false,
    subArgs: [],
  };
  const positionals: string[] = [];
  let endOfFlags = false;

  let i = 0;
  while (i < argv.length) {
    const a = argv[i]!;
    if (endOfFlags || !a.startsWith('-') || a === '-') {
      positionals.push(a);
      i++;
      continue;
    }
    if (a === '--') {
      endOfFlags = true;
      i++;
      continue;
    }

    let flag = a;
    let inlineValue: string | undefined;
    if (a.startsWith('--') && a.includes('=')) {
      const eq = a.indexOf('=');
      flag = a.slice(0, eq);
      inlineValue = a.slice(eq + 1);
    }

    const nextValue = (): string => {
      if (inlineValue !== undefined) return inlineValue;
      const v = argv[i + 1];
      if (v === undefined) throw new ConfigError(t('args.missingValue', { flag }));
      i++;
      return v;
    };

    switch (flag) {
      case '-h':
      case '--help':
        args.help = true;
        break;
      case '-v':
      case '--version':
        args.version = true;
        break;
      case '-p':
      case '--print':
        args.print = true;
        break;
      case '--output-format': {
        const v = nextValue();
        if (v !== 'text' && v !== 'json' && v !== 'stream-json') {
          throw new ConfigError(t('args.badOutputFormat', { value: v }));
        }
        args.outputFormat = v;
        break;
      }
      case '-m':
      case '--model':
        args.model = nextValue();
        break;
      case '--provider':
        args.provider = nextValue();
        break;
      case '--permission-mode': {
        const v = nextValue();
        if (!isPermissionMode(v)) {
          throw new ConfigError(t('args.badPermissionMode', { value: v, modes: PERMISSION_MODES.join(', ') }));
        }
        args.permissionMode = v;
        break;
      }
      case '--allowedTools':
      case '--allowed-tools':
        args.allowedTools.push(...splitList(nextValue()));
        break;
      case '--disallowedTools':
      case '--disallowed-tools':
        args.disallowedTools.push(...splitList(nextValue()));
        break;
      case '-c':
      case '--continue':
        args.continueSession = true;
        break;
      case '-r':
      case '--resume': {
        args.resumeFlag = true;
        if (inlineValue !== undefined) {
          args.resume = inlineValue;
        } else if (argv[i + 1] !== undefined && !argv[i + 1]!.startsWith('-')) {
          args.resume = argv[i + 1]!;
          i++;
        } else {
          args.resume = '';
        }
        break;
      }
      case '--max-turns': {
        const v = Number(nextValue());
        if (!Number.isInteger(v) || v <= 0) throw new ConfigError(t('args.badMaxTurns'));
        args.maxTurns = v;
        break;
      }
      default:
        throw new ConfigError(t('args.unknown', { arg: a }));
    }
    i++;
  }

  if (positionals.length > 0 && SUBCOMMANDS.includes(positionals[0]!) && !args.print) {
    args.subcommand = positionals.shift();
    args.subArgs = positionals;
    return args;
  }
  if (positionals.length > 0) args.prompt = positionals.join(' ');
  return args;
}

export function helpText(version: string): string {
  if (getLocale() === 'en') {
    return `Mogong v${version} — a vendor-neutral coding agent for the terminal

Usage:
  mogong [options] [prompt]          interactive session (optionally with an initial prompt)
  mogong -p "prompt" [options]       headless mode: print the result and exit

Options:
  -p, --print               headless mode (print result and exit)
      --output-format <fmt>  text | json | stream-json (only with -p, default text; stream-json emits NDJSON events)
  -m, --model <name>        model; may be provider/model
      --provider <name>     provider (preset name or custom profile name)
      --permission-mode <m> default | acceptEdits | plan | bypassPermissions
      --allowedTools <list> comma-separated allow rules, e.g. "Bash(npm test:*),Read"
      --disallowedTools <l> comma-separated deny rules
  -c, --continue            continue the latest session in this directory
  -r, --resume [id]         resume a session (latest if omitted)
      --max-turns <n>       maximum turns per request
  -v, --version             print version
  -h, --help                show help

Subcommands:
  mogong sessions            list saved sessions in this directory
  mogong config              show effective config and resolved provider/model (keys redacted)
  mogong mcp                 list MCP servers, tools, resources and prompts
  mogong plugin <cmd>        list | search | add | remove plugins
  mogong acp                 run as an ACP (Agent Client Protocol) server over stdio

Preset providers: deepseek, qwen, zhipu, kimi, minimax, siliconflow, openrouter, openai, gemini, ollama, mock
Config: ~/.mogong/settings.json · project .mogong/settings.json · .mogong/settings.local.json · .mcp.json
Language: settings.json "language": "en" or MOGONG_LANG=en (default zh)
`;
  }
  return `墨工 Mogong v${version} — 厂商中立的终端编码 Agent

用法:
  mogong [选项] [提示词]            交互式会话（可带初始提示启动）
  mogong -p "提示词" [选项]         无头模式：输出结果后退出

选项:
  -p, --print                headless 模式（打印结果后退出）
      --output-format <fmt>  text | json | stream-json（仅 -p，默认 text；stream-json 输出 NDJSON 事件流）
  -m, --model <name>         模型；可写 provider/model
      --provider <name>      provider（预设名或自定义 profile 名）
      --permission-mode <m>  default | acceptEdits | plan | bypassPermissions
      --allowedTools <list>  逗号分隔的 allow 规则，如 "Bash(npm test:*),Read"
      --disallowedTools <l>  逗号分隔的 deny 规则
  -c, --continue             继续当前目录最近的会话
  -r, --resume [id]          恢复指定会话（缺省为最近）
      --max-turns <n>        单次请求的最大轮数
  -v, --version              版本
  -h, --help                 帮助

子命令:
  mogong sessions            列出当前目录的历史会话
  mogong config              显示生效配置与 provider/model 解析结果（Key 脱敏）
  mogong mcp                 列出 MCP server 状态、工具、资源与提示词
  mogong plugin <cmd>        插件管理：list | search | add | remove
  mogong acp                 以 ACP（Agent Client Protocol）服务端模式运行（stdio JSON-RPC）

预设 provider: deepseek, qwen, zhipu, kimi, minimax, siliconflow, openrouter, openai, gemini, ollama, mock
配置: ~/.mogong/settings.json · 项目 .mogong/settings.json · .mogong/settings.local.json · .mcp.json
语言: settings.json 的 "language": "en" 或环境变量 MOGONG_LANG=en（默认中文）
`;
}
