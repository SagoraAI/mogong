# 7. 项目计划

> 墨工 Mogong 设计文档 · 第 7 篇（共 7 篇）· v0.3.0（2027-01-01）· [返回文档索引](index.cn.md) · [English](07-project-plan.md) · 章节编号全文档连续（§7.x）

## 7.1 里程碑

| 阶段 | 内容 | 验收标准 | 状态 |
|---|---|---|---|
| **M0 骨架** | core 类型、config/settings/presets、providers（sse / openai-compatible / mock）、`createProvider` | 假 fetch 单元测试通过；`resolveModelConfig` 测试通过 | ✅ 已完成（2026-12-30） |
| **M1 内核** | 9 个内置工具（M4 补 `WebSearch` 后共 10 个）、权限引擎与规则、hooks、Agent loop、会话存储、context/compaction、cost | MockProvider 端到端测试：工具真实落盘、事件序列、JSONL 重放、压缩、abort、hook 阻断 | ✅ 已完成（2026-12-30） |
| **M2 可用** | AgentRuntime、Slash 命令（内建 + 自定义）、CLI（参数/子命令）、print 模式、Ink TUI | `mogong -p` 用 mock 跑通（text/json）；TUI 冒烟通过 | ✅ 已完成（2026-12-30） |
| **M3 扩展** | MCP（stdio）、Task 子代理、`mogong mcp/config/sessions`、`/init`、`/cost` | MCP fixture、子代理集成测试通过 | ✅ 已完成（2026-12-30） |
| **M4 打磨** | 并行只读工具调度、Skills、原生适配器（Ollama 原生 / Gemini）、持久记忆、会话回退、插件包与插件管理、MCP（Streamable HTTP / legacy SSE / OAuth / resources / prompts）、WebSearch、ACP 服务端、stream-json、i18n、Biome、Windows 兼容与 CI、演示 cast；ACP 高级能力（terminal / 远程 fs）、MCP sampling / elicitation、托管插件市场、真实第三方 OAuth 联调、GIF 渲染留待后续 | 新增测试全绿、lint/typecheck/build 通过、文档同步 | ✅ 核心完成（2026-12-30）；上述后续项未做（2027-01-01 补齐：ACP `session/load`、ACP 客户端终端代理与客户端 fs 代理） |

> **当前进度（2027-01-01）**：v0.3.0 已发布。M0–M3 全部完成，M4 核心完成（并行只读工具、Skills、Ollama 原生 / Gemini 适配器、跨会话项目记忆 `/remember`、会话回退 `/rewind`、插件包与 `mogong plugin`、MCP Streamable HTTP / legacy SSE / OAuth / resources / prompts、`WebSearch`、`mogong acp` ACP 服务端、`--output-format stream-json`、TUI 40ms 节流 / Tab 补全 / 多行输入、中英 i18n）；v0.2.0 的 TUI 升级另见[产品架构 §3.3](03-product-architecture.cn.md)与[技术架构 §5.10](05-technical-architecture.cn.md)（折叠摘要与明细展开、应用内滚动视口、`Ctrl+B` 后台 Bash、Markdown 渲染、可自定义键位 `~/.mogong/keybindings.json`、鼠标选复制与粘贴），v0.2.0 可构建、可运行。`npm run lint`（Biome）、`npm run typecheck`、`npm run build` 通过；`npm test` 31 个测试文件 / 339 个用例全绿（不访问网络、不需要真实 API Key）；`mogong -p`（text / json / stream-json）与 Ink TUI（伪终端驱动）均已用 mock provider 端到端冒烟通过。中英文文档已就位：英文默认（`README.md`、`docs/*.md`）与中文版（`README.cn.md`、`docs/*.cn.md`），另含 Provider 兼容性文档 `docs/providers.md` / `docs/providers.cn.md`。仓库配套（CONTRIBUTING、CODE_OF_CONDUCT、CHANGELOG、CI workflow 含 `windows-latest`、issue/PR 模板、examples、`npm run smoke` / `demo:cast` 脚本）与 package.json 发布元数据已就绪；真实端点联调（DeepSeek `deepseek-chat` / `deepseek-reasoner`：流式文本、工具调用、CLI 端到端 Write→Bash）已通过；npm publish 待维护者执行。v0.3.0 新增：TUI 可配置状态行 `statusLine`（内建 HUD / 外部命令 / 余额查询）、按币种与缓存的成本估算、ACP `session/load`、ACP 客户端终端代理（Bash 走 `terminal/*`）与 ACP 客户端 fs 代理（Read / Write / Edit 走 `fs/*`）。

## 7.2 工作分解（WBS）

| 工作包 | 交付物 | 依赖 | 估算（人日） |
|---|---|---|---|
| WP1 核心与配置 | `core/*`、`config/settings.ts`、`config/presets.ts` | — | 0.5（已完成） |
| WP2 Provider | `providers/sse.ts` `openai.ts` `mock.ts` `index.ts` + 单测 | WP1 | 0.5 |
| WP3 工具 | `tools/*`（10 个工具 + 公共路径/glob/file-state）+ 单测 | WP1 | 1.0 |
| WP4 权限与 Hooks | `permissions/*`、`hooks/runner.ts` + 单测 | WP1 | 0.5 |
| WP5 会话 | `session/store.ts` + 单测 | WP1 | 0.3 |
| WP6 Agent 内核 | `agent/context.ts` `compaction.ts` `loop.ts` `cost.ts` + MockProvider 集成测试 | WP2–WP5 | 1.0 |
| WP7 Runtime 与命令 | `agent/runtime.ts`、`commands/registry.ts` | WP6 | 0.5 |
| WP8 CLI 与输出 | `cli.ts`、`ui/print.ts`、冒烟测试 | WP7 | 0.5 |
| WP9 TUI | `ui/app.tsx` `components.tsx` | WP7 | 1.0 |
| WP10 MCP 与子代理 | `mcp/client.ts` `http-client.ts` `sse-client.ts` `oauth.ts` `manager.ts`、`Task` 子代理、`mogong mcp` | WP6 | 0.7 |
| WP11 文档与发布 | README、示例配置、LICENSE、CI、CHANGELOG | 全部 | 0.3 |
| WP12 M4 扩展 | 原生适配器、并行只读工具、Skills、项目记忆、回退、插件包与 `mogong plugin`、`WebSearch`、ACP 服务端、i18n、Biome、Windows CI、`scripts/demo-cast.ts` | WP1–WP11 | 3.0（已完成） |

合计约 6.8 人日（不含 M4 与社区维护）；含 M4（WP12）约 9.8 人日。

## 7.3 版本发布计划

| 版本 | 内容 | 对应里程碑 |
|---|---|---|
| **v0.1.0**（MVP） | 核心循环 + 10 内置工具 + 权限 + hooks + MCP + 子代理 + 压缩 + 会话 + TUI + `-p` text/json + 内建命令 + 自定义命令 + `/init` | M0–M3 |
| v0.2.0 | M4：TUI 打磨（节流、命令补全、多行输入、折叠摘要与明细展开、应用内滚动视口、`Ctrl+B` 后台 Bash、Markdown 渲染、可自定义键位、鼠标选复制与粘贴）、gemini 预设与原生适配器（Ollama 原生 / Gemini）、并行只读工具、Skills、持久记忆、回退、MCP Streamable HTTP / legacy SSE / OAuth / resources / prompts、插件包与 `mogong plugin`、WebSearch、ACP 服务端、stream-json、i18n、Biome、Windows 兼容与 CI | M4 |
| v0.3.0（2027-01-01） | TUI 可配置状态行 `statusLine`（内建 HUD / 外部命令 / 余额查询）、按币种与缓存的成本估算、ACP `session/load`、ACP 客户端终端代理、ACP 客户端 fs 代理（Read / Write / Edit） | M4 后续（ACP 部分） |
| v0.4.0（计划） | MCP sampling / elicitation、托管插件市场、真实第三方 OAuth 联调、GIF 渲染与截图、深层诊断英文文案 | M4 后续 |
| v1.0.0 | 配置/事件/插件 API 稳定化，兼容性承诺生效 | — |

发布物：npm 包 `mogong`；GitHub 仓库 `SagoraAI/mogong` 的 release 与 CHANGELOG。

## 7.4 发布与社区协作

- 仓库初始化：MIT-NC LICENSE、中文 README + English README、CONTRIBUTING、CODE_OF_CONDUCT、issue/PR 模板
- CI（GitHub Actions）：Node 20/22/24 矩阵跑 `typecheck`、`test`、`build`
- 好上手切入点（good first issue）：新增厂商预设模板、TUI 文案/配色、更多 mock 脚本场景、文档翻译
- 贡献流程：新增 provider 预设/适配器、自定义命令模板、hook 示例做成 `examples/` 目录收集
- 版本策略：语义化版本；会话格式与配置字段向后兼容

## 7.5 风险与应对

| 风险 | 影响 | 应对 |
|---|---|---|
| 各家 OpenAI 兼容层字段/行为不一 | 某些模型工具调用失败、usage 缺失、请求 400 | profile 开关 + 容错解析 + 本地估算 + 契约测试；问题端点先改配置绕过 |
| 推理模型禁用 `temperature` 等参数 | 400 错误 | `temperature` 仅显式配置时发送；`extraBody` 解锁厂商专属参数 |
| 上下文窗口虚标 / 压缩时机不准 | 超限报错 | 保守估算；`contextWindow` 可手工调低；压缩失败不崩溃 |
| Ink 长输出 / 高频重绘性能 | 卡顿 | 应用内滚动视口（不再用 `<Static>` 写终端滚动历史，见[技术架构 §5.10](05-technical-architecture.cn.md)）；流式增量按 40ms 合并刷新；已完成回合折叠为单行摘要、明细按需展开 |
| 权限绕过 | 数据破坏 | 默认 ask + 硬拒绝 + realpath + 安全测试；`bypassPermissions` 显式开启并可见 |
| 工具调用 id 异常 / 重复 | 历史配对失败 | 缺失 id 自动补；保证每个 tool_use 必有配对 tool_result（含中断） |
| 单人维护精力有限 | 进度慢 | 文档与扩展点清晰化，降低贡献门槛；先把 M0–M3 做扎实再扩功能 |

## 7.6 路线图（M4 之后）

已完成：

- ✅ 原生协议适配器：Gemini `generateContent`、Ollama 原生 `/api/chat`
- ✅ 并行工具调度：同一 assistant 消息中的只读 / `concurrencySafe` 工具并发，写操作串行
- ✅ Skills（渐进披露）与插件包（commands / skills / hooks / mcpServers）+ `mogong plugin` 安装 / 搜索 / 卸载
- ✅ 跨会话项目记忆（`/remember` → 项目 `MEMORY.md`）与回退（`/rewind`）
- ✅ MCP：Streamable HTTP、legacy SSE、OAuth 2.1、resources / prompts 桥接
- ✅ `WebSearch` 工具（Tavily / Brave / 自定义端点）
- ✅ ACP 服务端（`mogong acp`：initialize / session/new / session/load / session/prompt / session/update / request_permission / cancel），含客户端终端代理（Bash 走 `terminal/*`）与客户端 fs 代理（Read / Write / Edit 走 `fs/*`）
- ✅ TUI 可配置状态行 `statusLine`（内建 HUD / 外部命令 / 余额查询）与按币种 / 缓存的成本估算
- ✅ `--output-format stream-json` 事件流（脚本 / 编辑器可消费）
- ✅ 工程化：Biome lint/format、中英 i18n（核心文案）、Windows 兼容实现与 CI `windows-latest`、`npm run demo:cast` 生成 cast 演示

待做：

- MCP sampling / elicitation、真实第三方 OAuth 服务联调
- 托管插件市场（当前索引 JSON 可由团队 / 社区自行托管）
- GIF / 截图：`scripts/demo-cast.ts` 产出 `.cast`，转 GIF 需安装 asciinema / agg
- Windows 实机验证结果（等待 GitHub Actions 首次运行）
- 深层工具 / 校验诊断的英文文案补全（当前 i18n 覆盖 CLI、配置错误与 TUI 关键文案）

---
