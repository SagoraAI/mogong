export type Locale = 'zh' | 'en';

let currentLocale: Locale = 'zh';

export function setLocale(locale: Locale): void {
  currentLocale = locale;
}

export function getLocale(): Locale {
  return currentLocale;
}

/**
 * 解析界面语言：settings.language 优先，其次 MOGONG_LANG / MOGONG_LANGUAGE，默认中文。
 * 以 "en" 开头（如 en、en-US）视为英文，其余视为中文。
 */
export function resolveLocale(
  settings?: { language?: string } | undefined,
  env: NodeJS.ProcessEnv = process.env,
): Locale {
  const raw = settings?.language?.trim() || env.MOGONG_LANG || env.MOGONG_LANGUAGE || '';
  if (!raw) return 'zh';
  return raw.toLowerCase().startsWith('en') ? 'en' : 'zh';
}

/** [中文, English] */
const MESSAGES = {
  // CLI 顶层
  'cli.errorPrefix': ['错误：', 'Error: '],
  'cli.configErrorPrefix': ['配置错误：', 'Config error: '],
  'cli.fatalPrefix': ['致命错误：', 'Fatal error: '],
  'cli.needPrompt': [
    '错误：-p 模式需要提示词（作为参数传入，或通过 stdin 管道输入）。',
    'Error: -p mode needs a prompt (pass it as an argument or pipe it via stdin).',
  ],
  // CLI 子命令
  'cli.sessionsEmpty': ['当前目录还没有历史会话。', 'No saved sessions in this directory yet.'],
  'cli.mcpNotConfigured': [
    '未配置 MCP server。可在 settings.json 的 mcpServers 或项目 .mcp.json 中配置。',
    'No MCP servers configured. Add them under mcpServers in settings.json or in the project .mcp.json.',
  ],
  'cli.mcpConnected': ['● {name}  已连接（{count} 个工具）', '● {name}  connected ({count} tools)'],
  'cli.mcpExtra': [
    '    资源：{resources} 个 · 提示词：{prompts} 个',
    '    resources: {resources} · prompts: {prompts}',
  ],
  'cli.mcpDisconnected': ['○ {name}  未连接：{error}', '○ {name}  disconnected: {error}'],
  'cli.mcpResourceLine': ['    - 资源 {uri}', '    - resource {uri}'],
  'cli.mcpPromptLine': ['    - 提示词 {name}', '    - prompt {name}'],
  'cli.resumeNoSession': ['当前目录还没有可恢复的会话。', 'No resumable session in this directory yet.'],
  'cli.resumeNotFound': [
    '找不到会话 "{id}"（用 mogong sessions 查看可用会话）。',
    'Session "{id}" not found (use mogong sessions to list sessions).',
  ],
  // 插件子命令
  'cli.pluginUsage': [
    '用法：mogong plugin <list | search <关键词> | add <本地目录 | git URL | 名称> | remove <名称>>',
    'Usage: mogong plugin <list | search <query> | add <local dir | git URL | name> | remove <name>>',
  ],
  'cli.pluginListEmpty': ['尚未安装任何插件（~/.mogong/plugins）。', 'No plugins installed yet (~/.mogong/plugins).'],
  'cli.pluginListHeader': ['已安装插件（共 {count} 个）：', 'Installed plugins ({count}):'],
  'cli.pluginDisabled': ['已停用', 'disabled'],
  'cli.pluginSearchUsage': ['用法：mogong plugin search <关键词>', 'Usage: mogong plugin search <query>'],
  'cli.pluginSearchNoRegistry': [
    '未配置插件索引：请在 settings.json 设置 pluginRegistry，或设置环境变量 MOGONG_PLUGIN_REGISTRY（本地文件路径或 URL）。',
    'No plugin registry configured: set pluginRegistry in settings.json or MOGONG_PLUGIN_REGISTRY (local path or URL).',
  ],
  'cli.pluginSearchEmpty': ['没有匹配的插件。', 'No matching plugins.'],
  'cli.pluginInstalled': ['已安装插件 {name}{version} 到 {dir}', 'Installed plugin {name}{version} to {dir}'],
  'cli.pluginRemoved': ['已卸载插件 {name}（{dir}）', 'Removed plugin {name} ({dir})'],
  'cli.pluginNotFound': ['未找到已安装的插件 {name}。', 'Plugin {name} is not installed.'],
  'cli.pluginAddUsage': [
    '用法：mogong plugin add <本地目录 | git URL | 索引中的插件名>',
    'Usage: mogong plugin add <local dir | git URL | registry name>',
  ],
  'cli.pluginRemoveUsage': ['用法：mogong plugin remove <插件名>', 'Usage: mogong plugin remove <name>'],
  // CLI 参数
  'args.missingValue': ['参数 {flag} 需要一个值。', 'Option {flag} requires a value.'],
  'args.unknown': ['未知参数：{arg}（用 --help 查看用法）', 'Unknown option: {arg} (see --help)'],
  'args.badOutputFormat': [
    '--output-format 只支持 text、json 或 stream-json，收到 "{value}"。',
    '--output-format supports only text, json, or stream-json; got "{value}".',
  ],
  'args.badPermissionMode': [
    '无效的权限模式 "{value}"。可选：{modes}',
    'Invalid permission mode "{value}". Valid values: {modes}',
  ],
  'args.badMaxTurns': ['--max-turns 需要一个正整数。', '--max-turns requires a positive integer.'],
  // 配置解析
  'settings.noProvider': [
    [
      '未配置模型 provider：找不到可用的 provider。可以这样配置：',
      '  1) 导出任一内置预设的 Key 环境变量，例如：export DEEPSEEK_API_KEY=sk-...',
      '  2) 或在 ~/.mogong/settings.json 中设置 "provider": "deepseek" 与 "providers": {...}',
      '  3) 或命令行指定 --provider <name>（可用预设：{presets}）',
      '  （示例：export OPENAI_API_KEY=... 后重试；当前 MOGONG_HOME={home}）',
    ].join('\n'),
    [
      'No model provider configured: no usable provider found. Configure one by:',
      '  1) Exporting a built-in preset API key, e.g. export DEEPSEEK_API_KEY=sk-...',
      '  2) Or setting "provider": "deepseek" and "providers": {...} in ~/.mogong/settings.json',
      '  3) Or passing --provider <name> (available presets: {presets})',
      '  (e.g. export OPENAI_API_KEY=... and retry; current MOGONG_HOME={home})',
    ].join('\n'),
  ],
  'settings.unknownProvider': [
    '未知的 provider "{provider}"。可用预设：{presets}；或在 ~/.mogong/settings.json 的 providers 中自定义该 profile。',
    'Unknown provider "{provider}". Available presets: {presets}; or define this profile under providers in ~/.mogong/settings.json.',
  ],
  'settings.missingModel': [
    '未指定模型：provider "{provider}" 没有默认模型。请用 --model 指定，或在 settings.json 设置 "model" / providers.{provider}.model，或设置环境变量 MOGONG_MODEL。',
    'No model specified: provider "{provider}" has no default model. Pass --model, or set "model" / providers.{provider}.model in settings.json, or set MOGONG_MODEL.',
  ],
  'settings.unreadableConfig': ['无法读取配置文件 {file}：{error}', 'Cannot read config file {file}: {error}'],
  'settings.invalidJson': [
    '配置文件不是合法 JSON：{file}（{error}）',
    'Config file is not valid JSON: {file} ({error})',
  ],
  'settings.topLevelNotObject': [
    '配置文件顶层必须是 JSON 对象：{file}',
    'Config file must have a JSON object at the top level: {file}',
  ],
  // print 模式日志
  'print.toolEnd': ['[tool] {name}: {status}{denied} ({ms}ms)', '[tool] {name}: {status}{denied} ({ms}ms)'],
  'print.denied': [' (denied)', ' (denied)'],
  'print.compact': ['[compact] 已压缩 {dropped} 条历史消息', '[compact] compacted {dropped} history messages'],
  // TUI
  'tui.workdir': ['工作目录：{cwd}', 'Working directory: {cwd}'],
  'tui.welcomeHint': [
    '输入消息开始对话；/help 查看命令；Esc / Ctrl+C 可中断当前任务。',
    'Type a message to start; /help lists commands; Esc / Ctrl+C interrupts the current task.',
  ],
  'tui.placeholder': ['输入消息，/help 查看命令…', 'Type a message, /help for commands…'],
  'tui.placeholderBusy': ['运行中…（esc 中断）', 'Running… (esc to interrupt)'],
  'tui.pasteText': ['粘贴文本', 'Pasted text'],
  'tui.pasteMoreLines': [' +{n} 行', ' +{n} lines'],
  'tui.jumpToBottom': ['回到底部 · Ctrl+End', 'Jump to bottom · Ctrl+End'],
  'tui.copiedChars': ['已复制 {n} 字符', 'Copied {n} chars'],
  'tui.copyHint': [
    '拖选文本松开即复制 · Ctrl+C 复制选区 · Ctrl+V 或右键粘贴剪贴板',
    'Drag to select and copy on release · Ctrl+C copies selection · Ctrl+V or right-click pastes clipboard',
  ],
  'tui.clipboardEmpty': ['剪贴板为空', 'Clipboard is empty'],
  'tui.copyFailed': ['复制失败：{error}', 'Copy failed: {error}'],
  'tui.copyTmuxHint': ['已复制 {n} 字符（tmux 缓冲区，前缀 + ] 粘贴）', 'Copied {n} chars (tmux buffer, prefix + ])'],
  'tui.jumpToBottomNew': ['{n} 条新消息 · 回到底部 · Ctrl+End', '{n} new messages · Jump to bottom · Ctrl+End'],
  'tui.jumpToBottomNewOne': ['1 条新消息 · 回到底部 · Ctrl+End', '1 new message · Jump to bottom · Ctrl+End'],
  'tui.modelPickerTitle': ['选择模型', 'Select a model'],
  'tui.suggestMore': ['… 共 {n} 条命令，↑/↓ 浏览', '… {n} commands · ↑/↓ to browse'],
  'tui.modelCurrent': ['（当前）', '(current)'],
  'tui.modelPickerHint': [
    '↑/↓ 选择 · Enter 确认 · Esc 取消 · 也可输入 /model <model> 直接切换',
    '↑/↓ select · Enter confirm · Esc cancel · or type /model <model>',
  ],
  'tui.modeSwitched': ['权限模式：{mode}', 'Permission mode: {mode}'],
  // 状态行（statusLine 内建 HUD）
  'tui.statusTurnCost': ['本轮 {cost}', 'turn {cost}'],
  'tui.statusSessionCost': ['累计 {cost}', 'session {cost}'],
  'tui.statusCacheHit': ['缓存 {pct}%', 'cache {pct}%'],
  'tui.statusBalance': ['余额 {amount}', 'bal {amount}'],
  'tui.statusLineBadType': [
    'statusLine.type 只能是 builtin 或 command，已按 builtin 处理。',
    'statusLine.type must be "builtin" or "command" — using builtin.',
  ],
  'tui.statusLineNoCommand': [
    'statusLine.type 为 command 但缺少 command，已回退默认状态栏。',
    'statusLine.type is "command" but no command is set — falling back to the default status bar.',
  ],
  'tui.statusLineBadBalance': [
    'statusLine.balance 缺少 apiUrl，已忽略余额显示。',
    'statusLine.balance has no apiUrl — balance display disabled.',
  ],
  'tui.statusLineCommandFailed': ['状态行命令失败：{error}', 'Status line command failed: {error}'],
  'tui.statusLineBalanceFailed': ['余额查询失败：{error}', 'Balance request failed: {error}'],
  'tui.historySearchPrefix': ['(反向搜索) ', '(reverse-i-search) '],
  'tui.historySearchNoMatch': ['(无匹配)', '(no matches)'],
  'tui.modelSwitched': [
    '已切换到 {provider}/{model}（上下文窗口 {window}，maxTokens {maxTokens}）。',
    'Switched to {provider}/{model} (context window {window}, maxTokens {maxTokens}).',
  ],
  'tui.modelSwitchFailed': ['切换失败：{error}', 'Switch failed: {error}'],
  'tui.compacted': [
    '已压缩上下文：丢弃 {dropped} 条历史消息，保留摘要（{len} 字）。',
    'Context compacted: dropped {dropped} history messages, kept a summary ({len} chars).',
  ],
  'tui.runEnded': ['运行已结束', 'Run finished'],
  'tui.commandError': ['命令执行出错：{error}', 'Command failed: {error}'],
  'tui.thinking': ['思考：', 'Thinking: '],
  'tui.denied': ['已拒绝', 'denied'],
  'tui.moreLines': ['…（共 {n} 行）', '… ({n} lines)'],
  'tui.expandHint': ['(ctrl+o 展开)', '(ctrl+o to expand)'],
  'tui.expandHintFormat': ['({shortcut} 展开)', '({shortcut} to expand)'],
  'tui.noOutput': ['(无输出)', '(no output)'],
  'tui.approvalTitle': ['需要授权：{tool}', 'Approval required: {tool}'],
  'tui.approvalHint': [
    'y/Enter 允许一次 · a 本次会话总是允许 · n/Esc 拒绝',
    'y/Enter allow once · a always allow this session · n/Esc deny',
  ],
  'tui.runningEsc': ['esc 中断', 'esc to interrupt'],
  'tui.runningTokens': ['↓ {n} tokens', '↓ {n} tokens'],
  'tui.runningThought': ['思考 {n}s', 'thought for {n}s'],
  'tui.tipHelp': ['提示：输入 /help 查看命令与快捷键', 'Tip: Type /help for commands and shortcuts'],
  'tui.tipCopy': [
    '提示：拖选转录文本松开即复制，/copy 复制最后一条回复',
    'Tip: Drag to select and copy transcript text; /copy copies the last reply',
  ],
  'tui.tipExpand': [
    '提示：点击折叠的工具结果或按 Ctrl+O 可展开完整内容',
    'Tip: Click collapsed tool results or press Ctrl+O to expand details',
  ],
  'tui.tipPaste': [
    '提示：Ctrl+V 或右键粘贴剪贴板，多行文本会折叠为占位符',
    'Tip: Ctrl+V or right-click pastes the clipboard; multi-line text collapses to a placeholder',
  ],
  'tui.tipScroll': [
    '提示：运行中按 Esc 中断，PgUp 或滚轮查看历史',
    'Tip: Press Esc to interrupt; PgUp or the wheel scrolls history',
  ],
  'tui.helpHeader': ['可用命令：', 'Available commands:'],
  'tui.helpShortcuts': [
    '快捷键：Enter 发送 · 行尾 \\ + Enter 换行 · Tab 补全命令 · Shift+Tab 切换权限模式 · Alt+P 模型选择 · Ctrl+R 历史搜索 · Ctrl+T 显示/隐藏待办 · Ctrl+L 重绘 · 粘贴多行文本折叠为占位符、提交时展开 · 点击折叠的工具结果/思考文本可展开或收起 · Ctrl+O 折叠/明细视图 · 明细中 Ctrl+E 切换全部展开/预览、Esc/q 退出 · 拖拽选择转录文本自动复制 · Ctrl+C / Ctrl+Shift+C 复制选区 · Ctrl+V 粘贴剪贴板 · PgUp/PgDn 或滚轮滚动记录 · Ctrl+Home/Ctrl+End 顶部/底部 · Esc/Ctrl+C 中断 · 空闲时 Ctrl+C 清空输入 / 再按退出 · Ctrl+D 退出 · 键位可在 ~/.mogong/keybindings.json 自定义',
    'Keys: Enter send · trailing \\ + Enter newline · Tab completes commands · Shift+Tab cycles permission mode · Alt+P model picker · Ctrl+R history search · Ctrl+T show/hide todos · Ctrl+L redraw · multi-line paste collapses to a placeholder and expands on submit · click a collapsed tool result/thinking text to expand or collapse it · Ctrl+O toggles condensed/detailed view · in detailed view Ctrl+E toggles expand-all/preview and Esc/q exits · drag to select transcript text and copy · Ctrl+C / Ctrl+Shift+C copies selection · Ctrl+V pastes clipboard · PgUp/PgDn or wheel scrolls the transcript · Ctrl+Home/Ctrl+End top/bottom · Esc/Ctrl+C interrupt · idle Ctrl+C clears input / again exits · Ctrl+D exits · customize keys in ~/.mogong/keybindings.json',
  ],
  'tui.customSuffix': ['（{kind}自定义）', ' ({kind} custom)'],
  'tui.kindProject': ['项目', 'project'],
  'tui.kindUser': ['用户', 'user'],
  'tui.kindPlugin': ['插件', 'plugin'],
  'tui.kindMcp': ['MCP', 'MCP'],
} as const satisfies Record<string, readonly [string, string]>;

export type MessageKey = keyof typeof MESSAGES;

/** 取当前语言的文案，并替换 {name} 占位符 */
export function t(key: MessageKey, params?: Record<string, string | number>): string {
  const entry = MESSAGES[key];
  let text: string = entry[currentLocale === 'en' ? 1 : 0];
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replaceAll(`{${k}}`, String(v));
    }
  }
  return text;
}
