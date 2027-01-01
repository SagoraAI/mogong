**中文** | [English](README.md)

# 墨工 Mogong

> 厂商中立、协议优先的终端编码 Agent —— 一套循环，接所有兼容模型。

Node.js ≥ 20 · TypeScript · MIT-NC（禁止商用）· 状态：**v0.3.0 已发布**

## 项目介绍

**墨工（Mogong）** 是一个运行在终端里的 AI 编码 Agent：它能读写代码、执行命令、搜索代码库、调用 MCP 工具、派生子代理，并通过权限系统把有副作用的操作交给你确认。

它归属 [SagoraAI 社区](https://github.com/SagoraAI)，不属于任何模型厂商，也**不接入 Anthropic（Claude）API** —— 模型默认通过 **OpenAI 兼容协议**接入：DeepSeek、通义千问、智谱 GLM、Kimi、MiniMax、SiliconFlow、OpenRouter、OpenAI、Ollama 本地模型，以及任意自定义兼容端点；另有 **Ollama 原生**与 **Gemini** 两个原生协议适配器。

核心特性：

- **模型自由**：换模型 = 改配置（provider profile），一个 CLI 用遍所有 OpenAI 兼容端点
- **预设开箱即用**：内置 DeepSeek / 通义 / GLM / Kimi / MiniMax / SiliconFlow / OpenRouter / OpenAI / Gemini / Ollama 等预设，多数导出一个 Key 环境变量就能跑；任意 OpenAI 兼容端点可自定义配置
- **完整的 Agent 能力**：工具循环与只读工具并发、权限审批、记忆文件与跨会话记忆、Hooks、MCP（stdio / SSE / Streamable HTTP，含 OAuth / resources / prompts）、子代理、Skills 与插件、WebSearch、ACP 服务端、上下文压缩、会话恢复与 `/rewind` 回退
- **中英双语、CJK 友好**：中英双语文档，界面与错误信息可切换语言（默认中文，可用 `language` / `MOGONG_LANG` 切英文），CJK 感知的 token 估算
- **轻量可控**：运行时只依赖 `ink`、`react`、`zod`、`string-width`、`wrap-ansi` 五个包；无厂商 SDK、无遥测、BYOK

## 快速上手

**环境要求**：Node.js ≥ 20；Linux / macOS（Windows 提供 cmd.exe 兼容实现与 CI 验证，WSL 可用）。

### 1. 安装

目前从源码构建（npm 包尚未发布）：

```bash
git clone https://github.com/SagoraAI/mogong.git
cd mogong
npm install
npm run build
npm link          # 之后即可全局使用 mogong 命令
```

npm 发布后可直接：`npm install -g mogong`。

### 2. 配置模型 Key

导出任一内置预设的 API Key 环境变量即可 —— 自动探测 provider 与默认模型：

| 预设 | Key 环境变量 | 默认模型 |
|---|---|---|
| `deepseek` | `DEEPSEEK_API_KEY` | `deepseek-flash` |
| `qwen`（`dashscope`） | `DASHSCOPE_API_KEY` | `qwen-plus` |
| `zhipu`（`glm`） | `ZHIPUAI_API_KEY` | `glm-4.6` |
| `kimi`（`moonshot`） | `MOONSHOT_API_KEY` | `kimi-k2-turbo-preview` |
| `minimax` | `MINIMAX_API_KEY` | `MiniMax-M2` |
| `siliconflow` | `SILICONFLOW_API_KEY` | `deepseek-ai/DeepSeek-V3` |
| `openrouter` | `OPENROUTER_API_KEY` | 需自填 |
| `openai` | `OPENAI_API_KEY` | 需自填 |
| `gemini` | `GEMINI_API_KEY` | `gemini-2.5-pro` |
| `ollama` | —（本地，免 Key） | 需自填，如 `qwen3-coder:30b` |

```bash
export DEEPSEEK_API_KEY=sk-...
```

`mock` 是脚本化的假模型，用于测试与离线演示。任意其他 OpenAI 兼容端点可在 `~/.mogong/settings.json`（或项目里的 `.mogong/settings.json`）的 `providers` 中自定义，详见[Provider 兼容性](docs/providers.cn.md)与[技术架构 · CLI 与配置](docs/05-technical-architecture.cn.md)。用 `mogong config` 可以查看解析后的生效配置。

Web 搜索：导出 `TAVILY_API_KEY` 或 `BRAVE_API_KEY`（或在 `settings.json` 设置 `webSearch`），模型即可使用内置 `WebSearch` 工具。

状态行：在 `settings.json` 里配置 `statusLine` 可以更换 TUI 底部状态行 —— `{ "type": "builtin", "balance": { "apiUrl": "https://api.deepseek.com/user/balance" } }` 使用内建 HUD（本轮费用 / 缓存命中 / 会话累计 / 账户余额），`{ "type": "command", "command": "./examples/statusline/statusline.sh" }` 则把状态 JSON 从 stdin 交给外部命令、用它的 stdout 当状态行。详见[技术架构 · 配置](docs/05-technical-architecture.cn.md) 与 `examples/settings.example.json`。

### 3. 运行

```bash
mogong                                   # 交互式 TUI
mogong "帮我给 utils 补单元测试"            # 带初始提示启动
mogong -p "修复 src/a.ts 的类型错误"        # 无头模式（脚本 / CI）
mogong -p "总结改动" --output-format json --allowedTools "Bash(git diff:*)"
mogong -p "总结改动" --output-format stream-json     # NDJSON 事件流，供脚本 / IDE 消费
mogong --provider ollama --model qwen3-coder:30b
mogong -c                                # 继续当前目录最近的会话
mogong plugin list                       # 插件管理（list / search / add / remove）
mogong acp                               # 作为 ACP 服务端供编辑器 / IDE 接入
```

交互模式下：Enter 发送，行尾 `\` + Enter 换行，Tab 补全 slash 命令；Esc / Ctrl+C 中断；需要授权时 `y` 允许一次、`a` 本次会话总是允许、`n` 拒绝；`/help` 查看全部命令（`/compact`、`/model`、`/sessions`、`/resume`、`/permissions`、`/cost`、`/copy`、`/remember`、`/rewind`、`/init`、`/clear`、`/exit`）。

TUI 交互：同一回合里已完成的工具调用与思考折叠成一行摘要，单击转录区任意位置或 `Ctrl+O` 展开明细（明细里 `Ctrl+E` 切换全部展开 ↔ 折叠预览，`Esc` / `q` 退出）；`Shift+Tab` 循环权限模式、`Alt+P` 模型选择器、`Ctrl+R` 增量历史搜索、`Ctrl+T` 显隐待办、`Ctrl+L` 清屏重绘、`Ctrl+B` 把运行中的前台 Bash 转入后台；`PgUp` / `PgDn`、鼠标滚轮与 `Ctrl+Home` / `Ctrl+End` 滚动转录视口；鼠标拖选自动复制、右键复制或粘贴、`Ctrl+V` 粘贴剪贴板（多行文本折叠为占位符）；助手回复按 Markdown 渲染。键位可在 `~/.mogong/keybindings.json` 自定义。

权限模式（`--permission-mode`）：`default`（副作用操作需审批）· `acceptEdits`（自动放行文件编辑）· `plan`（只读）· `bypassPermissions`（除硬拒绝外全部放行）。

界面与错误信息支持中英文切换：在 `settings.json` 设置 `"language": "en"`，或运行前 `export MOGONG_LANG=en`（默认中文）。

### 不用 Key 也能试用

`mock` provider 会按脚本回放对话，离线就能看到 TUI 和工具调用的效果：

```bash
mkdir -p /tmp/mogong-demo/.mogong
cat > /tmp/mogong-demo/.mogong/settings.json <<'EOF'
{ "provider": "mock", "providers": { "mock": { "type": "mock", "script": [{ "text": "你好，我是墨工。" }] } } }
EOF
cd /tmp/mogong-demo && mogong -p "打个招呼"
```

### 常见问题

- `未配置模型 provider`：没有可用 provider —— 导出任一预设的 Key 环境变量，或在 `settings.json` 里设置 `provider`
- `缺少 API Key` / HTTP 401：Key 缺失或错误 —— 检查该预设对应的环境变量名
- HTTP 404：检查 `baseUrl` 与模型名；HTTP 429：被限流（已自动重试）
- HTTP 400 / 上下文长度报错：调低该 provider profile 的 `contextWindow`，或执行 `/compact`

## 文档

完整设计文档：英文（默认）**[docs/index.md](docs/index.md)** · 中文 **[docs/index.cn.md](docs/index.cn.md)**，包含：项目愿景、功能需求、产品架构、技术需求、技术架构、设计规划、项目计划与术语表。

## 开发

```bash
npm run dev         # 用 tsx 直接运行 src/cli.ts
npm run lint        # Biome lint + format 检查
npm run typecheck
npm test            # 31 个 vitest 测试文件；不访问网络、不需要真实 API Key
npm run build
npm run demo:cast   # 可选：用 mock 会话生成 asciinema .cast 演示
npm run smoke -- --provider deepseek --model deepseek-chat   # 可选：用真实 Key 冒烟一个厂商端点
```

## 贡献

欢迎提交 issue 和 PR：bug 反馈、新增厂商预设、OpenAI 兼容端点适配经验、文档与示例。详见 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。英文文档（`*.md`）与中文文档（`*.cn.md`）请保持同步。

## 许可

MIT-NC（MIT + 非商业条款）：允许个人、教育、学术研究与非营利使用，禁止任何商业用途。完整条款见 [LICENSE](LICENSE)。
