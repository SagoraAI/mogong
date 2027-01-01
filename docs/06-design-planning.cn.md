# 6. 设计规划

> 墨工 Mogong 设计文档 · 第 6 篇（共 7 篇）· v0.2.0（2027-01-01）· [返回文档索引](index.cn.md) · [English](06-design-planning.md) · 章节编号全文档连续（§6.x）

## 6.1 关键设计决策（ADR 摘要）

| # | 决策 | 备选方案 | 选择理由 | 代价 |
|---|---|---|---|---|
| D1 | 内部规范化的消息模型与事件流 | 直接透传厂商消息格式 | 上层与协议解耦；新增适配器不动核心 | 需要维护一层映射与测试 |
| D2 | OpenAI 兼容协议优先 | 每家写原生适配器 / 引入聚合 SDK | 覆盖绝大多数厂商与本地模型；零 SDK 依赖；配置驱动 | 需处理各家字段差异（profile 开关 + 容错解析） |
| D3 | 事件驱动的 Runtime，UI 只是消费者 | 循环内嵌在 TUI 里 | TUI / print / 未来 IDE 复用同一核心 | 事件类型需要稳定设计 |
| D4 | 权限引擎纯函数 + 可注入 Approver | 工具里直接 `confirm()` | 逻辑可单测；headless 可替换策略；审批与判定分离 | 多一层抽象 |
| D5 | 追加式 JSONL 会话日志（压缩也是事件） | SQLite / 覆盖写文件 | 零依赖、人类可读、崩溃安全、易做恢复与压缩重放 | 文件随会话增长；检索靠目录扫描 |
| D6 | zod 单一 schema 来源（`defineTool`） | 手写 JSON Schema + 手写校验 | 工具定义/校验/摘要一致，减少漂移 | 依赖 zod |
| D7 | 两级压缩：micro（清旧 tool_result）→ full（LLM 摘要） | 只用摘要 / 只截断 | 便宜的清理先做，避免频繁花 token 摘要 | 两处逻辑需维护 |
| D8 | 不实现 Anthropic 适配器 | 兼容 Anthropic 协议 | 项目定位：厂商中立，不绑 Claude | 无法直接接 Anthropic；也不为此背兼容包袱 |
| D9 | 原生 `fetch` + 手写 SSE | 用 `openai` SDK | 控制重试/容错/请求体；支持任意兼容端点与自定义头 | 约百行解析代码与测试 |
| D10 | 运行时依赖仅 ink/react/zod（v0.2.0 起为 ink / react / zod / `string-width` / `wrap-ansi` 共 5 个包，后两个用于 CJK 宽度换行） | 加 commander/chalk/globby 等 | 安装小、审计容易、供应链风险低 | 少量自实现（参数解析、glob、颜色用 Ink 自带） |
| D11 | 子代理独立上下文、只回传最终文本 | 共享主会话上下文 | 隔离上下文爆炸；可并行化（后续）；结果简洁 | 子代理看不到主会话细节，需在 prompt 里给全信息 |
| D12 | TUI 用 `<Static>` 静态区 + 动态区 —— **v0.2.0 起已被取代**：改用应用内滚动视口（`ink/components/ScrollBox.tsx` + 虚拟渲染窗口 `virtualItemRange`），转录区按回合折叠成单行摘要、明细按需展开，见[技术架构 §5.10](05-technical-architecture.cn.md)；代价是终端原生滚动历史不再包含转录内容，PgUp/PgDn 走应用内滚动 | 全量重绘 | 长会话不卡；历史自然进终端滚动缓冲 | 流式中的内容完成时才“定格” |
| D13 | 参数解析与子命令手写 | commander / yargs | 参数少；零依赖 | 选项解析需自己维护测试 |
| D14 | 插件采用目录 + 声明式 `plugin.json` 清单 | npm 包 / JS 运行时加载 | 零依赖、可审计、跨语言；插件只扩展命令 / Skills / Hooks / MCP 配置 | 不支持以代码形式自定义工具；能力受清单字段约束 |
| D15 | ACP 服务端基于 stdio NDJSON JSON-RPC 复用 AgentRuntime | 为编辑器写专用协议/插件 | 与 TUI / print 共用一套事件流；审批映射到 `session/request_permission`；`session/load` 用与客户端一致的会话 id 落盘，恢复时回放历史 | 2027-01-01：terminal 与 fs 客户端代理已实现（Read / Write / Edit 走 `fs/*`，Glob / Grep 仍在本地） |
| D16 | MCP OAuth 走标准发现 + PKCE + 本地令牌目录 | 要求用户手填 token | 除客户端注册与令牌缓存外无额外状态；刷新自动透明；无浏览器环境可手动复制授权 URL | 仅用 mock OAuth server 测试，真实第三方服务未联调 |

## 6.2 体验设计规范

- **配色语义**：成功/允许绿；错误/拒绝红；警告黄；用户输入 cyan；次要信息（思考、结果预览、路径）dim；助手正文默认色
- **符号体系**：`❯` 用户；`●` 工具调用；`◐` 运行中；`⎿` 工具结果预览；`✻` 思考 / spinner；`☐ ◐ ☑` 待办；`✻ mogong` 版本标识
- **文案**：界面与提示默认中文；错误信息三段式——**发生了什么 → 可能原因 → 下一步怎么做**（例：“缺少 API Key：未找到 DEEPSEEK_API_KEY。请在终端导出该变量，或在 settings.json 的 providers.deepseek.apiKeyEnv 指定变量名。”）
- **审批框**：一行标题（工具名+摘要）、一行原因、一行选项；默认焦点无（必须显式按键，避免误按 Enter 放行）
- **结果预览**：最多 3 行、每行 ≤120 字符，去空行；错误结果红色显示首行并保留预览
- **快捷键**：Enter 提交；Esc/Ctrl+C 中断（空闲时清空输入/退出）；Ctrl+D 退出；↑/↓ 历史；←/→ 光标；Backspace/Delete 删除

## 6.3 扩展设计规范

**新增一个模型服务（只需配置）**：在 `settings.providers.<name>` 写 `baseUrl`、`apiKeyEnv`、`model`、`contextWindow`（可选 `headers`、`extraBody`、`streamUsage`、`maxTokensField`）。

**新增一种原生协议（Provider 适配器）**：
1. 在 `src/providers/` 新建文件，实现 `Provider` 接口（`id`、`defaultModel`、`stream()`）
2. `stream()` 必须：恰好产出一条 `done`（含完整 `Message`）、把错误映射为 `ProviderError`、尊重 `signal`
3. 在 `src/providers/index.ts` 的 `createProvider` 中注册新 `type`
4. 在 `tests/` 增加假 transport 的单元测试

**新增一个工具**：
1. 在 `src/tools/` 新建文件，用 `defineTool({...})`
2. 明确 `readOnly`（决定默认是否自动放行）、`formatSummary`（UI/审批摘要）、`getResource`（规则匹配）、`getPaths`（cwd 边界）
3. 输出必须截断到上限；错误用 `{ isError: true }` 返回而不是抛异常（异常也会被捕获，但可读性差）
4. 在 `src/tools/index.ts` 的 `builtinTools` 中导出并加测试

**新增内建 Slash 命令**：在 `src/commands/registry.ts` 增加一个 `{name, description, handler}`；handler 返回 `{output?, action?}`，`action` 支持 `prompt`（展开后交给 Agent 执行）/`clear`/`exit`。

**新增自定义命令**：在 `.mogong/commands/<name>.md` 写 frontmatter `description` 与正文（`$ARGUMENTS` 占位）。

**Hooks 契约**：配置 `{matcher?, hooks: [{type:'command', command, timeout?}]}`；命令从 stdin 读 JSON、退出码 0/2/其他 语义见 5.8.1；不得依赖交互式输入。

**新增插件**：在 `~/.mogong/plugins/<name>/` 或 `.mogong/plugins/<name>/` 放 `plugin.json`（`name`、`version`、`commands`、`skills`、`hooks`、`mcpServers`、`enabled`）；清单内路径相对插件目录解析；项目插件按 name 覆盖同名用户插件。

**新增 Skill**：在 `.mogong/skills/<name>/SKILL.md`（或 `~/.mogong/skills/`）写 frontmatter（`name`、`description`）与正文；只有 name/description 进入系统提示，正文由模型按需 Read。

**项目长期记忆**：`/remember <内容>` 追加到 `~/.mogong/projects/<key>/MEMORY.md`；与 `MOGONG.md`（入库的团队规范）不同，它属于个人跨会话记忆。

**MCP resources / prompts**：server 返回 `resources/list` 时自动桥接只读工具 `mcp__<server>__read_resource`；返回 `prompts/list` 时自动注册为 slash 命令（参数用 `key=value`，单参数可直接位置传参）。

**ACP 客户端接入**：`mogong acp` 在 stdio 上提供 NDJSON JSON-RPC 2.0；AgentEvent 映射为 `session/update`（agent_message_chunk / agent_thought_chunk / tool_call / tool_call_update / plan），审批走 `session/request_permission`。

**Web 搜索**：`settings.webSearch`（`provider: tavily | brave | custom`、`endpoint`、`apiKeyEnv`、`maxResults`）；未显式配置时可由 `TAVILY_API_KEY` / `BRAVE_API_KEY` 自动探测。

**语言**：`settings.language`（`zh` 默认 / `en`）或环境变量 `MOGONG_LANG`；新增界面文案统一走 `src/i18n.ts` 的 `t()`，同时维护中英两份。

**兼容性承诺**：配置字段只增不删（未知字段忽略）；事件类型只增不改语义；`Provider` 接口变更走语义化版本主版本号。

## 6.4 安全设计（纵深防御）

```
模型输出（不可信）
  L1 输入校验：zod schema + rawArguments 检查（非法 JSON 不执行）
  L2 生命周期钩子：PreToolUse 可阻断（团队策略）
  L3 权限引擎：硬拒绝 → deny → ask → allow → 边界 → 模式默认
  L4 用户审批：人做最后决定（默认对副作用说“不”）
  L5 执行层：realpath 边界、进程组隔离、超时、输出截断
  L6 数据层：日志不含密钥；config 脱敏；会话仅本地
```

- 所有规则拒绝优先于放行（deny > allow）
- `bypassPermissions` 仅显式开启并持续显示在状态栏
- 发布前跑安全用例：危险命令、路径穿越（`../`、绝对路径、符号链接）、`.git` 写入、Key 脱敏

## 6.5 兼容性与演进设计

- OpenAI 兼容端点的“坑”统一收口在适配器 + profile 开关，不散落到上层（见 4.4）
- 遇到新端点的兼容问题，优先用 `headers` / `extraBody` / `streamUsage` / `maxTokensField` 配置解决；需要改代码时补一条契约测试
- 配置迁移：字段重命名保留旧名读取并提示，至少跨一个小版本
- 会话 JSONL 条目带 `type` 判别字段，新增条目类型不影响旧版本读取（未知类型跳过）

---
