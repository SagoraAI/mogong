# 4. 技术需求

> 墨工 Mogong 设计文档 · 第 4 篇（共 7 篇）· v0.3.0（2027-01-01）· [返回文档索引](index.cn.md) · [English](04-technical-requirements.md) · 章节编号全文档连续（§4.x）

## 4.1 运行环境与约束

- **运行时**：Node.js ≥ 20（开发环境 Node 26）；纯 ESM（`"type": "module"`）；TypeScript strict 模式编译到 `dist/`
- **平台**：Linux / macOS；Windows 提供兼容实现（cmd.exe / taskkill 等）并由 CI `windows-latest` 验证，POSIX 专用测试在 Windows 上跳过；WSL 可用
- **分布式**：npm 包 `mogong`，`bin.mogong → dist/cli.js`，只发布 `dist/`；`npm i -g mogong` 即用
- **硬约束**：
  - 不实现 Anthropic API 适配器，不引入 `@anthropic-ai/sdk`
  - 不引入任何模型厂商 SDK；OpenAI 兼容协议用原生 `fetch` + 手写 SSE
  - 运行时依赖仅 `ink`、`react`、`zod`、`string-width`、`wrap-ansi` 五个包（dev：`typescript`、`tsx`、`vitest`、类型包）
  - 不要求原生编译或额外二进制

## 4.2 非功能需求

| 类别 | 需求 |
|---|---|
| **性能** | CLI 冷启动进入可交互 < 1s（不含网络）；流式增量渲染对首 token 的额外开销 < 50ms；动态区重绘不随历史长度线性增长（静态历史不再重绘）；工具输出有字符上限防止上下文与渲染爆炸 |
| **可靠性** | 任何 provider 异常、工具异常、hook 异常都不会让进程崩溃（转 `notice` / `is_error`）；会话日志崩溃最多损坏最后一行，读取时跳过坏行；abort 后历史保持协议合法；重试仅针对未开始输出的请求 |
| **安全** | 有副作用工具默认需要确认；硬拒绝规则不可被普通规则覆盖；文件写入做 realpath 边界校验；API Key 只来自环境变量/配置，`mogong config` 脱敏、不写入会话日志或错误信息 |
| **隐私** | 除用户所配置的模型端点、WebFetch / WebSearch 目标、MCP server 与 OAuth 授权服务器外不发起任何网络请求；无遥测；会话仅本地存储 |
| **兼容性** | 对 OpenAI 兼容端点的字段差异容错（见 4.4）；配置文件未知字段忽略（向前兼容）；Linux/macOS/Windows（CI 验证）/WSL |
| **可维护性** | 严格模块边界（依赖方向单向）；核心类型集中在 `core/`；每个源文件职责单一；无循环依赖 |
| **可测试性** | 所有测试不访问网络、不需要真实 API Key；`MOGONG_HOME` 可重定向到临时目录实现完全隔离；MockProvider 与可注入 `fetchFn` 支撑端到端测试 |
| **可观测性** | 统一的 `AgentEvent` 流与 `notice` 级别；usage/cost 统计；`mogong config` 展示解析结果 |
| **可扩展性** | 新增模型协议 = 新增 `Provider` 实现并注册 `type`；新增工具 = `defineTool` 一个文件并加入 `builtinTools`；新增命令 = 一个内建对象或一个 `.md` 文件 |

## 4.3 依赖约束

| 依赖 | 用途 | 约束 |
|---|---|---|
| `ink` + `react` | TUI 渲染 | 仅 UI 层引入；核心/CLI 的 print 模式不加载（按需动态 import） |
| `zod` | 工具入参 schema 与校验 | 仅工具层使用；`z.toJSONSchema` 生成模型可见 schema |
| `string-width` + `wrap-ansi` | 终端显示宽度与按宽度换行（CJK 宽字符、Markdown 渲染、转录区行高估算） | 仅 UI/布局层使用，无传递依赖膨胀 |
| Node 内置模块 | `fs`、`path`、`child_process`、`crypto`、`os`、`node:readline` 等 | 无第三方替代 |

## 4.4 OpenAI 兼容端点兼容性矩阵

| 差异点 | 端点表现 | 我方策略 |
|---|---|---|
| 推理字段 | `reasoning_content`（DeepSeek/Qwen 等）或 `reasoning` | 两个字段都识别为 `thinking` |
| `delta.content` | 字符串 / null / `{text}` 数组 | 三种形态兼容 |
| usage 回报 | 有 / 无 / 仅部分字段 | `stream_options.include_usage` 可关；缺失时本地估算兜底；缓存命中取 `prompt_tokens_details.cached_tokens` 或 `prompt_cache_hit_tokens` |
| 输出上限字段 | `max_tokens` 或 `max_completion_tokens` | `maxTokensField` 开关，默认 `max_tokens` |
| 工具参数 | 分片 `arguments` 字符串、整对象、缺 id、重复 name | 按 index 累积拼接；name 去重；缺 id 自动补 `call_<n>`；非法 JSON 记 `rawArguments` 不执行 |
| 禁止参数 | 部分推理模型拒绝 `temperature`、空 `tools` | `temperature` 仅显式配置时发送；无工具时不发 `tools` |
| 厂商专属参数 | `enable_thinking`、`reasoning_effort`、`thinking` 等 | `extraBody` 任意合并进请求体 |
| `finish_reason` | `stop` / `tool_calls` / `length` / `content_filter` / 缺失 | 统一映射为内部 `StopReason`，有工具调用时 `stop` 也视为 `tool_use` |
| 鉴权 | Bearer Key / 免鉴权本地端点 / 自定义头 | `apiKey`、`apiKeyEnv`、`MOGONG_API_KEY`；`headers` 追加；localhost 免鉴权 |

## 4.5 安全需求（威胁与防护）

| 威胁 | 防护 |
|---|---|
| 提示注入诱导模型执行危险命令或越界写文件 | 模型输出视为不可信输入：工具入参 schema 校验 → 权限引擎 → 危险命令硬拒绝 → realpath 边界校验 → 用户审批 |
| 路径穿越（`..`、绝对路径、符号链接） | `realpath` 解析后比较是否在 cwd 内，越界升级为 ask；`.git/` 与 `~/.mogong/` 写入直接拒绝 |
| 读取敏感文件 | 读取 cwd 之外路径需审批（显式 allow 规则除外） |
| Shell 注入 | Bash 工具本身就是执行 shell 的工具，由权限模型约束；不把模型参数拼进其他工具的 shell 调用（hooks 通过 stdin 传 JSON） |
| 恶意 MCP server | MCP 工具调用同样走权限与 hooks；工具结果按不可信文本处理；启动失败隔离 |
| 密钥泄露 | Key 仅来自 env/配置；不落盘会话日志；`config` 子命令脱敏；错误信息不包含请求头 |
| 破坏性误操作 | `default` 默认 ask；`plan` 只读；`bypassPermissions` 需显式开启并在状态栏可见 |

---
