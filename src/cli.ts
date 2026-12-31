#!/usr/bin/env node
import process from 'node:process';
import { runAcpServer } from './acp/server.js';
import { AgentRuntime } from './agent/runtime.js';
import { type CliArgs, helpText, parseArgs } from './cli-args.js';
import { registerDynamicCommands } from './commands/registry.js';
import {
  isPermissionMode,
  loadSettingsWithInfo,
  mcpJsonPath,
  mogongHome,
  type PermissionMode,
  redactProfile,
  resolveModelConfig,
  settingsPaths,
} from './config/settings.js';
import { ConfigError, errorMessage } from './core/errors.js';
import { VERSION } from './core/version.js';
import { getLocale, resolveLocale, setLocale, t } from './i18n.js';
import { McpManager } from './mcp/manager.js';
import { installPlugin, listInstalledPlugins, removePlugin, searchPlugins } from './plugins/install.js';
import { applyPluginSettings } from './plugins/registry.js';
import { findSessionFile, listSessionFiles, SessionStore } from './session/store.js';
import { runPrintOnce } from './ui/print.js';

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString('utf8').trim();
}

function cmdConfig(cwd: string, args: CliArgs): number {
  const loaded = loadSettingsWithInfo(cwd);
  setLocale(resolveLocale(loaded.settings, process.env));
  const files = loaded.files;
  const settings = applyPluginSettings(loaded.settings, cwd);
  let resolved: ReturnType<typeof resolveModelConfig> | null = null;
  let error: string | null = null;
  try {
    resolved = resolveModelConfig(settings, { provider: args.provider, model: args.model }, process.env);
  } catch (err) {
    error = errorMessage(err);
  }
  const redactedProviders = settings.providers
    ? Object.fromEntries(Object.entries(settings.providers).map(([k, v]) => [k, redactProfile(v)]))
    : undefined;
  const display = {
    mogong_home: mogongHome(),
    cwd,
    settings_files_read: files,
    settings_files_checked: [...settingsPaths(cwd), mcpJsonPath(cwd)],
    effective_settings: { ...settings, providers: redactedProviders },
    resolved: resolved
      ? {
          provider: resolved.providerName,
          model: resolved.model,
          modelAlias: resolved.modelAlias,
          type: resolved.profile.type,
          baseUrl: resolved.profile.baseUrl,
          apiKeyEnv: resolved.profile.apiKeyEnv,
          contextWindow: resolved.contextWindow,
          maxTokens: resolved.maxTokens,
          profile: redactProfile(resolved.profile),
        }
      : null,
    resolve_error: error,
  };
  process.stdout.write(`${JSON.stringify(display, null, 2)}\n`);
  return 0;
}

function cmdSessions(cwd: string): number {
  const list = listSessionFiles(cwd);
  if (list.length === 0) {
    process.stdout.write(`${t('cli.sessionsEmpty')}\n`);
    return 0;
  }
  for (const s of list) {
    const when = new Date(s.updatedAt).toISOString().replace('T', ' ').slice(0, 19);
    process.stdout.write(
      `${s.sessionId}  ${when}  ${String(s.messageCount).padStart(3)} 条  [${s.model || '-'}]  ${s.preview || '(空)'}\n`,
    );
  }
  return 0;
}

async function cmdMcp(cwd: string): Promise<number> {
  const loaded = loadSettingsWithInfo(cwd);
  setLocale(resolveLocale(loaded.settings, process.env));
  const settings = applyPluginSettings(loaded.settings, cwd);
  const servers = settings.mcpServers ?? {};
  if (Object.keys(servers).length === 0) {
    process.stdout.write(`${t('cli.mcpNotConfigured')}\n`);
    return 0;
  }
  const { manager } = await McpManager.start(servers, cwd);
  try {
    for (const st of manager.status()) {
      if (st.connected) {
        process.stdout.write(`${t('cli.mcpConnected', { name: st.name, count: st.toolCount })}\n`);
        for (const tool of st.tools) {
          const desc = (tool.description ?? '').split('\n')[0]!.slice(0, 80);
          process.stdout.write(`    - mcp__${st.name}__${tool.name}${desc ? ` — ${desc}` : ''}\n`);
        }
        if (st.resourceCount > 0 || st.promptCount > 0) {
          process.stdout.write(`${t('cli.mcpExtra', { resources: st.resourceCount, prompts: st.promptCount })}\n`);
          for (const r of st.resources) {
            process.stdout.write(`${t('cli.mcpResourceLine', { uri: r.uri })}\n`);
          }
          for (const p of st.prompts) {
            process.stdout.write(`${t('cli.mcpPromptLine', { name: p.name })}\n`);
          }
        }
      } else {
        const unknown = getLocale() === 'en' ? 'unknown error' : '未知错误';
        process.stdout.write(`${t('cli.mcpDisconnected', { name: st.name, error: st.error ?? unknown })}\n`);
      }
    }
    return 0;
  } finally {
    await manager.close();
  }
}

async function cmdPlugin(cwd: string, args: CliArgs): Promise<number> {
  const loaded = loadSettingsWithInfo(cwd);
  setLocale(resolveLocale(loaded.settings, process.env));
  const settings = applyPluginSettings(loaded.settings, cwd);
  const registry = settings.pluginRegistry ?? process.env.MOGONG_PLUGIN_REGISTRY;
  const [action = '', ...rest] = args.subArgs;
  if (!action || action === 'help' || action === '--help' || action === '-h') {
    process.stdout.write(`${t('cli.pluginUsage')}\n`);
    return 0;
  }
  if (action === 'list' || action === 'ls') {
    const list = listInstalledPlugins();
    if (list.length === 0) {
      process.stdout.write(`${t('cli.pluginListEmpty')}\n`);
      return 0;
    }
    process.stdout.write(`${t('cli.pluginListHeader', { count: list.length })}\n`);
    for (const p of list) {
      const ver = p.version ? `@${p.version}` : '';
      const disabled = p.enabled ? '' : `  [${t('cli.pluginDisabled')}]`;
      const desc = p.description ? ` — ${p.description}` : '';
      process.stdout.write(`  ${p.name}${ver}${disabled}${desc}  (${p.dir})\n`);
    }
    return 0;
  }
  if (action === 'search') {
    const query = rest.join(' ').trim();
    if (!query) {
      process.stderr.write(`${t('cli.pluginSearchUsage')}\n`);
      return 1;
    }
    if (!registry) {
      process.stderr.write(`${t('cli.pluginSearchNoRegistry')}\n`);
      return 1;
    }
    const entries = await searchPlugins(registry, query);
    if (entries.length === 0) {
      process.stdout.write(`${t('cli.pluginSearchEmpty')}\n`);
      return 0;
    }
    for (const e of entries) {
      const ver = e.version ? `@${e.version}` : '';
      const desc = e.description ? ` — ${e.description}` : '';
      const src = e.url ?? e.path;
      process.stdout.write(`  ${e.name}${ver}${desc}${src ? `  [${src}]` : ''}\n`);
    }
    return 0;
  }
  if (action === 'add' || action === 'install') {
    const spec = rest.join(' ').trim();
    if (!spec) {
      process.stderr.write(`${t('cli.pluginAddUsage')}\n`);
      return 1;
    }
    const info = await installPlugin(spec, { cwd, registry, env: process.env });
    const ver = info.version ? `@${info.version}` : '';
    process.stdout.write(`${t('cli.pluginInstalled', { name: info.name, version: ver, dir: info.dir })}\n`);
    return 0;
  }
  if (action === 'remove' || action === 'rm' || action === 'uninstall') {
    const name = rest.join(' ').trim();
    if (!name) {
      process.stderr.write(`${t('cli.pluginRemoveUsage')}\n`);
      return 1;
    }
    const res = removePlugin(name);
    if (!res.removed) {
      process.stdout.write(`${t('cli.pluginNotFound', { name })}\n`);
      return 1;
    }
    process.stdout.write(`${t('cli.pluginRemoved', { name, dir: res.dir ?? '' })}\n`);
    return 0;
  }
  process.stderr.write(`${t('cli.pluginUsage')}\n`);
  return 1;
}

export async function runCli(argv: string[] = process.argv.slice(2)): Promise<number> {
  setLocale(resolveLocale(undefined, process.env));
  let args: CliArgs;
  try {
    args = parseArgs(argv);
  } catch (err) {
    process.stderr.write(`${errorMessage(err)}\n`);
    return 1;
  }
  if (args.help) {
    process.stdout.write(helpText(VERSION));
    return 0;
  }
  if (args.version) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }

  const cwd = process.cwd();

  try {
    if (args.subcommand === 'config') return cmdConfig(cwd, args);
    if (args.subcommand === 'sessions') return cmdSessions(cwd);
    if (args.subcommand === 'mcp') return await cmdMcp(cwd);
    if (args.subcommand === 'plugin') return await cmdPlugin(cwd, args);
    if (args.subcommand === 'acp') {
      return await runAcpServer({
        cwd,
        provider: args.provider,
        model: args.model,
        permissionMode: args.permissionMode,
      });
    }
  } catch (err) {
    process.stderr.write(`${t('cli.errorPrefix')}${errorMessage(err)}\n`);
    return 1;
  }

  try {
    const loaded = loadSettingsWithInfo(cwd);
    setLocale(resolveLocale(loaded.settings, process.env));
    const settings = applyPluginSettings(loaded.settings, cwd);
    const resolved = resolveModelConfig(settings, { provider: args.provider, model: args.model }, process.env);

    // 会话恢复
    let session: SessionStore | undefined;
    const resumeId = args.continueSession ? 'latest' : args.resumeFlag ? args.resume || 'latest' : undefined;
    if (resumeId !== undefined) {
      const file = findSessionFile(cwd, resumeId);
      if (!file) {
        throw new ConfigError(
          resumeId === 'latest' ? t('cli.resumeNoSession') : t('cli.resumeNotFound', { id: resumeId }),
        );
      }
      session = SessionStore.open(file);
    }

    let mode: PermissionMode = args.permissionMode ?? settings.permissions?.defaultMode ?? 'default';
    if (!args.permissionMode && isPermissionMode(process.env.MOGONG_PERMISSION_MODE)) {
      mode = process.env.MOGONG_PERMISSION_MODE;
    }

    // MCP
    const { manager: mcp, warnings: mcpWarnings } = await McpManager.start(settings.mcpServers ?? {}, cwd);
    registerDynamicCommands(mcp.commands);
    try {
      const runtime = new AgentRuntime({
        cwd,
        settings,
        resolved,
        session,
        mcpTools: mcp.tools,
        permissionMode: mode,
        extraAllowRules: args.allowedTools,
        extraDenyRules: args.disallowedTools,
        maxTurns: args.maxTurns,
      });

      if (args.print) {
        let prompt = args.prompt?.trim() ?? '';
        if (!prompt) prompt = await readStdin();
        if (!prompt) {
          process.stderr.write(`${t('cli.needPrompt')}\n`);
          return 1;
        }
        const onSigint = (): void => {
          runtime.abort();
        };
        process.on('SIGINT', onSigint);
        try {
          const res = await runPrintOnce(runtime, prompt, { outputFormat: args.outputFormat });
          return res.exitCode;
        } finally {
          process.off('SIGINT', onSigint);
        }
      }

      // 交互模式：动态加载 Ink，-p 模式不加载 UI
      const { runTui } = await import('./ui/app.js');
      await runTui({ runtime, initialPrompt: args.prompt, warnings: mcpWarnings });
      return 0;
    } finally {
      registerDynamicCommands([]);
      await mcp.close();
    }
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`${t('cli.configErrorPrefix')}${err.message}\n`);
      return 1;
    }
    process.stderr.write(`${t('cli.errorPrefix')}${errorMessage(err)}\n`);
    return 1;
  }
}

runCli()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    process.stderr.write(`${t('cli.fatalPrefix')}${errorMessage(err)}\n`);
    process.exitCode = 1;
  });
