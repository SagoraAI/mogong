# 2. 功能需求

> 墨工 Mogong 设计文档 · 第 2 篇（共 7 篇）· v0.3.0（2027-01-01）· [返回文档索引](index.cn.md) · [English](02-functional-requirements.md) · 章节编号全文档连续（§2.x）

优先级定义：**P0** = v0.1 必须具备；**P1** = v0.1 尽量 / v0.2；**P2** = 路线图。

## 2.1 功能地图

```
墨工 Mogong
├─ 交互与对话        流式输出 · 思考展示 · 输入编辑 · 中断 · 状态栏 · 待办
├─ 模型接入          Provider 抽象 · OpenAI 兼容适配器 · Ollama/Gemini 原生适配器 · 预设 · profile · /model · 重试
├─ 工具能力          Read Write Edit Bash Glob Grep TodoWrite Task WebFetch WebSearch · MCP 工具与资源
├─ 权限与安全        模式 · allow/deny/ask 规则 · 审批 · 硬拒绝 · 路径边界 · 先读后改
├─ 上下文与记忆      系统提示 · MOGONG.md/AGENTS.md/CLAUDE.md · 跨会话记忆(/remember) · @import · 压缩 · /cost · /init
├─ 扩展能力          Hooks · MCP(stdio/SSE/HTTP，OAuth) · 子代理 · Slash 命令 · 自定义命令 · Skills · 插件
├─ 会话管理          JSONL 持久化 · 列表 · 恢复 · 压缩重放 · /rewind
├─ 无头与自动化      -p text/json/stream-json · stdin · 退出码
└─ 配置与诊断        settings 分层 · 环境变量 · CLI 参数 · config/sessions/mcp/plugin/acp · 中英 i18n
```

## 2.2 需求清单

### 2.2.1 交互与对话

| ID | 需求 | 优先级 | 验收标准 |
|---|---|---|---|
| FR-1.1 | 交互式 TUI 多轮会话 | P0 | 启动进入 TUI；输入即运行；可连续多轮；历史可滚动回看 |
| FR-1.2 | 流式展示文本与思考 | P0 | `text_delta` 实时追加渲染；`thinking_delta` 以弱化样式展示；消息完成后进入静态历史区 |
| FR-1.3 | 输入编辑体验 | P0 | 支持字符插入、左右移动光标、退格/删除、上下翻历史、粘贴、Tab 补全 slash 命令、行尾 `\` + Enter 换行；运行中禁用输入 |
| FR-1.4 | 中断与退出 | P0 | 运行中 Esc / Ctrl+C 中断当前生成与工具；空闲时 Ctrl+C 清空输入，空输入再按退出；Ctrl+D 空输入退出 |
| FR-1.5 | 工具调用可视化 | P0 | 显示工具名+摘要、运行中状态、完成/失败/被拒状态、耗时、结果预览（最多 3 行） |
| FR-1.6 | 待办列表展示 | P1 | `TodoWrite` 调用后以 `☐ / ◐ / ☑` 列表进入历史区 |
| FR-1.7 | 状态栏 | P1 | 显示 模型 · provider · 权限模式 · token 累计 · 上下文占用 % · 会话号 · spinner |
| FR-1.8 | 欢迎信息与 /help | P1 | 启动展示版本、模型、cwd 与快捷提示；`/help` 列出全部命令 |

### 2.2.2 模型接入

| ID | 需求 | 优先级 | 验收标准 |
|---|---|---|---|
| FR-2.1 | Provider 抽象 + OpenAI 兼容适配器 | P0 | 支持流式文本、思考、工具调用（分片参数拼装）、tool 结果、usage、finish_reason 映射；SSE 容错解析 |
| FR-2.2 | 内置预设与别名 | P0 | deepseek、qwen(dashscope)、zhipu(glm/bigmodel)、kimi(moonshot)、minimax、siliconflow、openrouter、openai、gemini、ollama、mock 共 11 个预设 |
| FR-2.3 | 自定义 provider profile | P0 | 支持 baseUrl、apiKey、apiKeyEnv、model、models、contextWindow、maxTokens、temperature、streamUsage、maxTokensField、headers、extraBody |
| FR-2.4 | provider/model 解析 | P0 | 按 CLI > 环境变量 > settings > profile 默认 顺序解析；支持环境变量自动探测；缺失时给出可操作的配置指引 |
| FR-2.5 | 会话内切换模型 | P1 | `/model` 查看；`/model <name>` 或 `/model <provider>/<model>` 热切换 |
| FR-2.6 | Ollama 本地模型 | P0 | `type: ollama` 走 `/v1` 兼容端点，免鉴权 |
| FR-2.7 | Mock Provider | P0 | 脚本化文本/思考/工具调用；脚本耗尽后重复最后一轮；用于测试与演示 |
| FR-2.8 | 重试与错误提示 | P0 | 429/408/409/5xx/网络错误自动重试最多 2 次，尊重 `retry-after`；401/404/429 给出中文可读提示；流中途错误不重试 |
| FR-2.9 | usage 估算兜底 | P1 | provider 未回报 usage 时用本地估算填充；`cacheReadTokens` 能识别则展示 |
| FR-2.10 | 厂商参数透传 | P1 | `extraBody` 可覆盖/添加任意请求字段（如 `enable_thinking`、`reasoning_effort`） |
| FR-2.11 | 原生协议适配器 | P1 | `type: "ollama-native"`（Ollama 原生 `/api/chat`，NDJSON 流）与 `type: "gemini"`（Gemini `streamGenerateContent`，SSE，`x-goog-api-key` 鉴权）；`gemini` 预设随附 |

### 2.2.3 工具能力

| ID | 需求 | 优先级 | 验收标准 |
|---|---|---|---|
| FR-3.1 | `Read` | P0 | 带行号（`%6d\t`）输出；offset/limit；单行超 2000 字符截断；二进制/目录/不存在给出明确错误；记录读取状态 |
| FR-3.2 | `Write` | P0 | 自动建父目录；返回新建/覆盖与大小；更新读取状态 |
| FR-3.3 | `Edit` | P0 | 精确替换；未先读 → 报错；读取后文件被外部改动 → 报错；非唯一匹配 → 报错（除非 `replace_all`）；返回 diff 预览 |
| FR-3.4 | `Bash` | P0 | bash -c 在 cwd 执行；独立进程组；超时(默认 120s/上限 600s)与中断杀整组；stdout/stderr 各截断 30k 字符；非零退出标记错误 |
| FR-3.5 | `Glob` | P0 | `*` `**` `?` `{a,b}` 匹配；跳过忽略目录；按 mtime 倒序；最多 200 条 |
| FR-3.6 | `Grep` | P0 | 正则搜索；content / files_with_matches / count 三种输出；ignore_case；可选 glob 过滤；跳过二进制 |
| FR-3.7 | `TodoWrite` | P0 | 更新会话待办并发 `todos` 事件；免审批 |
| FR-3.8 | `Task` 子代理 | P0 | `general-purpose` 与 `explore` 两种类型；独立上下文；返回最终报告；用量并入主会话 |
| FR-3.9 | `WebFetch` | P0 | 仅 http(s)；HTML 转纯文本；最多 50k 字符；超时保护 |
| FR-3.13 | `WebSearch` | P1 | 通过 Tavily / Brave / 自定义 endpoint 搜索（`settings.webSearch` 或 `TAVILY_API_KEY` / `BRAVE_API_KEY` 自动探测）；返回标题、URL、摘要；每页最多 10 条；只读且可并发 |
| FR-3.10 | MCP 工具桥接 | P0 | 命名 `mcp__<server>__<tool>`；原样 JSON Schema；结果文本拼接 |
| FR-3.11 | 输入校验与错误回传 | P0 | 每个工具调用先校验；非法 JSON 参数（`rawArguments`）与校验失败返回 `is_error` 结果，不执行；未知工具返回错误并列出可用工具 |
| FR-3.12 | 只读工具并发 | P1 | 同一 assistant 消息中的多个工具调用，若工具存在、`readOnly` 且 `concurrencySafe`、参数校验通过、权限检查为 allow，则并发执行；事件与结果按原始顺序回放；写操作与需审批调用保持串行 |

### 2.2.4 权限与安全

| ID | 需求 | 优先级 | 验收标准 |
|---|---|---|---|
| FR-4.1 | 四种权限模式 | P0 | `default` / `acceptEdits` / `plan` / `bypassPermissions` 行为符合 5.6 判定顺序 |
| FR-4.2 | 规则语法与来源 | P0 | `Tool` / `Tool(spec)`；`Bash(xxx:*)` 前缀；文件工具路径 glob；MCP glob 与前缀；allow/deny/ask 三类 + 来源标签 |
| FR-4.3 | 审批交互 | P0 | `y`/Enter 允许一次；`a` 本次会话总是允许；`n`/Esc 拒绝并可填写原因回传模型 |
| FR-4.4 | 非交互默认拒绝 | P0 | print 模式下未经规则允许的 ask 一律拒绝并说明如何放行 |
| FR-4.5 | 硬拒绝规则 | P0 | 危险 Bash（rm -rf / 或 ~、mkfs、写块设备、shutdown/reboot、fork 炸弹）、写 `.git/`、写 `~/.mogong/` 一律拒绝 |
| FR-4.6 | 工作目录边界 | P0 | 真实路径逃出 cwd 的文件操作升级为 ask（显式 allow 规则可放行） |
| FR-4.7 | 先读后改与陈旧检测 | P1 | 未 Read 过的文件不能 Edit；文件 mtime 变化后 Edit 报“请重新读取” |
| FR-4.8 | 会话内规则与查看 | P1 | “总是允许”写入引擎会话规则；`/permissions` 展示模式与全部规则 |

### 2.2.5 上下文与记忆

| ID | 需求 | 优先级 | 验收标准 |
|---|---|---|---|
| FR-5.1 | 系统提示拼装 | P0 | 包含角色、环境（cwd/平台/日期/模型/provider）、行为准则、工具约定、权限说明、记忆文件 |
| FR-5.2 | 记忆文件分层加载 | P0 | 全局 `~/.mogong/MOGONG.md` → 各级祖先目录至 cwd，按 `MOGONG.md` → `AGENTS.md` → `CLAUDE.md` 取第一个 |
| FR-5.3 | `@import` 引用展开 | P1 | 围栏外 `@相对路径`/`@~/...` 递归内联；深度上限 5；防环；总量上限 60k 字符 |
| FR-5.4 | CJK 感知 token 估算 | P0 | CJK 字符 ≈1.0 token/字，其他 ≈0.27 token/字符；含消息开销与工具定义估算；有单测 |
| FR-5.5 | micro-compact | P1 | 保留最近 4 条消息；更早的 `tool_result` >1500 字符替换为占位说明 |
| FR-5.6 | 自动 full compact | P0 | 估算 >80% 窗口触发；LLM 摘要 + 保留最近尾巴（≤ min(15% 窗口, 20000 tokens)）；失败不崩溃只告警 |
| FR-5.7 | 压缩持久化与 `/compact` | P0 | 追加 `compact{summary, kept, dropped}` 日志；恢复时从最后一条 compact 重放；`/compact [指示]` 手动触发 |
| FR-5.8 | `/cost` | P1 | 显示累计输入/输出 token、估算费用（已知模型）、上下文占用 % |
| FR-5.9 | `/init` | P1 | 以预设提示让 agent 分析仓库并生成 `MOGONG.md` |
| FR-5.10 | 跨会话项目记忆 | P1 | `~/.mogong/projects/<key>/MEMORY.md` 存放项目级长期记忆；`/remember <内容>` 追加；启动时载入系统提示（与会话日志分离） |

### 2.2.6 扩展能力

| ID | 需求 | 优先级 | 验收标准 |
|---|---|---|---|
| FR-6.1 | Hooks | P0 | PreToolUse / PostToolUse / UserPromptSubmit / SessionStart / Stop；matcher 正则；exit 0/2/其他 语义；JSON `decision`/`additionalContext`；超时默认 60s |
| FR-6.2 | MCP stdio 客户端 | P0 | initialize 握手、tools/list 分页、tools/call、ping；单 server 失败仅告警；退出时清理子进程 |
| FR-6.3 | 子代理 | P0 | `Task` 工具；`explore` 只读工具集；`general-purpose` 除 Task 外全部工具；深度上限 2；30 轮上限；不写主会话消息日志 |
| FR-6.4 | 内建 Slash 命令 | P0 | `/help /clear /compact /model /sessions /resume /permissions /cost /init /exit` |
| FR-6.5 | 自定义 Slash 命令 | P1 | `.mogong/commands/<name>.md` 与 `~/.mogong/commands/<name>.md`；frontmatter 描述；`$ARGUMENTS` 展开；项目同名优先 |
| FR-6.6 | Skills 渐进披露 | P1 | `.mogong/skills/<name>/SKILL.md`（及 `~/.mogong/skills/`、插件目录）的 name/description 索引进系统提示，正文按需 Read |
| FR-6.7 | MCP 传输（Streamable HTTP / legacy SSE） | P1 | `type: "http"`：POST JSON-RPC，响应支持 JSON 与 SSE，`Mcp-Session-Id` 会话，close 发 DELETE；`type: "sse"`：GET 事件流等待 `endpoint` 事件，再 POST messages，响应走 SSE `message` 事件 |
| FR-6.8 | 插件包与插件管理 | P1 | `~/.mogong/plugins/<name>/plugin.json` 与 `.mogong/plugins/<name>/plugin.json` 声明 commands / skills / hooks / mcpServers（项目同名覆盖用户，`enabled: false` 跳过）；`mogong plugin list/search/add/remove` 支持本地目录、git URL 与插件索引（`pluginRegistry` 或 `MOGONG_PLUGIN_REGISTRY`） |
| FR-6.9 | MCP OAuth 2.1 | P1 | `http` / `sse` 传输设置 `oauth: true` 或配置对象：资源元数据发现（RFC 9728）→ 授权服务器元数据（RFC 8414）→ 动态客户端注册 → PKCE 授权码 + 本地回调 → 令牌存于 `~/.mogong/mcp-auth/` 并支持 `refresh_token` 刷新；401 时自动刷新并重试一次 |
| FR-6.10 | MCP resources / prompts | P1 | `resources/list` + `resources/read` 桥接为只读工具 `mcp__<server>__read_resource`；`prompts/list` + `prompts/get` 自动注册为 slash 命令（参数 `key=value`，单参数可位置传参） |

### 2.2.7 会话管理

| ID | 需求 | 优先级 | 验收标准 |
|---|---|---|---|
| FR-7.1 | JSONL 持久化 | P0 | `~/.mogong/projects/<basename>-<hash>/<sessionId>.jsonl`；`meta/message/compact/usage` 四类条目；逐条即时落盘 |
| FR-7.2 | 恢复会话 | P0 | `-c/--continue` 最近会话；`-r/--resume [id]` 指定或最近；TUI `/resume [id]`（id 前缀或 `latest`） |
| FR-7.3 | 会话列表 | P1 | `mogong sessions` 与 `/sessions` 输出 id、时间、模型、首条消息预览，按时间倒序 |
| FR-7.4 | 压缩后重放 | P0 | 加载时应用 `compact` 条目：历史 = 摘要消息 + kept 尾巴 |
| FR-7.5 | 按项目目录隔离 | P0 | 不同 cwd 的会话互不可见；项目 key 由 realpath 哈希生成 |
| FR-7.6 | 会话内回退 | P1 | `/rewind [n]` 截回到前 n 条用户消息之前（默认 1），并向会话日志追加 `rewind` 记录以保持恢复一致 |

### 2.2.8 无头与自动化

| ID | 需求 | 优先级 | 验收标准 |
|---|---|---|---|
| FR-8.1 | `-p/--print` 文本输出 | P0 | 正文流式写 stdout；工具/压缩/notice 写 stderr；退出码 0 成功 / 1 出错 |
| FR-8.2 | JSON 输出 | P0 | `--output-format json` 结束时 stdout 输出 `{result, session_id, usage, cost_usd?, num_turns, is_error}` |
| FR-8.3 | stdin 提示词 | P1 | `-p` 无位置参数且 stdin 非 TTY 时读取 stdin 为提示词 |
| FR-8.4 | 会话持久化一致 | P0 | print 模式同样写会话日志，JSON 输出带 `session_id` 可被 `--resume` 恢复 |
| FR-8.5 | 流式事件输出 | P1 | `--output-format stream-json` 以 NDJSON 逐行输出 AgentEvent（text_delta / thinking_delta / tool_use / done / compact 等），供脚本与 IDE 消费 |
| FR-8.6 | ACP 服务端 | P1 | `mogong acp`：stdio NDJSON JSON-RPC 2.0，支持 `initialize` / `session/new` / `session/load`（恢复磁盘会话并回放历史）/ `session/prompt` / `session/cancel`；事件映射为 `session/update`（agent_message_chunk / agent_thought_chunk / tool_call / tool_call_update / plan）；审批通过 `session/request_permission` 交给客户端（allow_once / allow_always / reject）；文件工具在会话 cwd 本地执行 |

### 2.2.9 配置与诊断

| ID | 需求 | 优先级 | 验收标准 |
|---|---|---|---|
| FR-9.1 | settings 分层合并 | P0 | 全局 → 项目 → 项目本地 → `.mcp.json` → 环境变量 → CLI；合并规则符合 5.11 |
| FR-9.2 | 环境变量 | P0 | `MOGONG_HOME`、`MOGONG_PROVIDER`、`MOGONG_MODEL`、`MOGONG_PERMISSION_MODE`、`MOGONG_API_KEY`、`MOGONG_LANG`、`MOGONG_PLUGIN_REGISTRY` |
| FR-9.3 | CLI 参数 | P0 | `-p`、`--output-format`、`-m/--model`、`--provider`、`--permission-mode`、`--allowedTools`、`--disallowedTools`、`-c`、`-r`、`--max-turns`、`-v`、`-h` |
| FR-9.4 | `mogong config` | P1 | 输出生效配置、provider/model 解析结果与配置文件路径；Key 脱敏 |
| FR-9.5 | `mogong sessions` / `mogong mcp` | P1 | 会话列表；MCP server 连接状态、工具、资源与提示词清单 |
| FR-9.6 | 项目 `.mcp.json` | P1 | 自动合并项目根 `.mcp.json` 的 `mcpServers` |
| FR-9.7 | 界面语言（i18n） | P1 | `settings.language`（zh 默认 / en）或 `MOGONG_LANG`：CLI `--help`、参数/配置错误、print 模式日志、TUI 关键文案支持中英切换 |

## 2.3 典型用户场景

1. **首次使用**：`export DEEPSEEK_API_KEY=... && mogong` → 自动探测到 deepseek 预设与默认模型 → 直接对话
2. **日常任务**：让墨工修复类型错误 → 它用 Grep/Read 定位 → 用 Edit 修改 → 用 Bash 跑测试（按规则需审批）→ 汇报结果
3. **只读探索**：`--permission-mode plan` 让 agent 只分析、出方案，不落任何修改
4. **自动化/CI**：`mogong -p "总结最近改动" --output-format json --allowedTools "Bash(git diff:*)"`，脚本解析 JSON
5. **恢复会话**：`mogong -c` 或 `/resume ab12cd` 接着昨天的会话继续
6. **本地模型**：`settings.json` 配 ollama profile，`mogong --provider ollama --model qwen3-coder:30b`
7. **扩展团队规范**：在 `.mogong/settings.json` 配 allow/deny 规则与 PostToolUse lint hook；写 `.mogong/commands/review.md` 作为团队自定义命令

---
