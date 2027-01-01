# 面向国产模型用户的终端编码 Agent：墨工 Mogong v0.2.0 发布

> 一套循环，接所有兼容模型。不绑定厂商，不接 Claude API，无遥测，自带 API Key。

---

## 一个真实的尴尬

终端里的 AI 编码 Agent，已经证明是效率最高的工作方式之一。但真要用起来，很多国内开发者会撞上同一面墙：

- 好用的闭源工具，通常只认一家模型厂商的接口；
- 国产开源项目不少，但大多由模型厂商自己出品，路线服务于自家模型和套餐，其中还有不少是国外项目的 fork；
- 手上有 DeepSeek、通义千问、智谱 GLM、Kimi、MiniMax 的 Key，价格便宜、还能本地部署，却没有一套把它们开箱接进去的成熟 Agent 工具。

于是就有了**墨工（Mogong）**。

它归属 SagoraAI 社区，以 MIT-NC（禁止商用）许可开源，**不属于任何模型厂商**，也**不接入 Anthropic（Claude）API**——模型走的是 OpenAI 兼容协议，以及两个原生适配器（Ollama 原生、Gemini）。

名字取「墨家工匠」之意：墨家重逻辑、尚实干、善器械。

---

## 它长什么样

一句话：**运行在终端里的编码 Agent**。它能读写代码、执行命令、搜索代码库、调用 MCP 工具、派生子代理；凡是有副作用的操作，默认都要你点头。

一条命令进入交互式 TUI：

```bash
mogong                                   # 交互式 TUI
mogong "帮我给 utils 补单元测试"            # 带初始提示启动
mogong -p "修复 src/a.ts 的类型错误"        # 无头模式（脚本 / CI）
mogong -c                                # 继续当前目录最近的会话
```

也可以完全脚本化：

```bash
mogong -p "总结改动" --output-format stream-json   # NDJSON 事件流，供脚本 / IDE 消费
mogong -p "总结改动" --output-format json --allowedTools "Bash(git diff:*)"
```

或者作为 ACP 服务端，被编辑器 / IDE 接入：

```bash
mogong acp
```

---

## 三个最核心的理由

### 1. 模型自由：换模型 = 改一行配置

内置 11 个预设，多数情况下**导出一个 Key 环境变量就能跑**：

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
mogong
```

任意其他 OpenAI 兼容端点，在 `~/.mogong/settings.json` 或项目里的 `.mogong/settings.json` 写一个 profile 就行，不用改代码。配置是分层的：用户配置 → 项目配置 → `settings.local.json` → `.mcp.json` → 环境变量 → 命令行参数。想看解析后的生效配置，`mogong config` 一目了然（Key 会脱敏）。

还支持 `--model default` 这个别名：字面意思是「用这个 provider 的默认模型」，不会被原样发给接口。

### 2. 不是玩具：完整的 Agent 能力

很多「模型套壳 CLI」只有一问一答。墨工是一套完整的循环：

- **工具集**：`Read` / `Write` / `Edit`（先读后改、唯一性与过期校验）/ `Bash`（进程组、超时、输出上限）/ `Glob` / `Grep` / `TodoWrite` / `Task`（派生子代理）/ `WebFetch` / `WebSearch`
- **只读工具并发执行**：一条消息里多个只读调用同时跑，事件和结果仍按原始顺序回放；写操作和需要审批的调用保持串行
- **权限系统**：四种模式 `default`（副作用操作需审批）/ `acceptEdits` / `plan`（只读）/ `bypassPermissions`，外加 `allow` / `deny` / `ask` 规则、内置硬拒绝、路径逃逸校验
- **MCP 全家桶**：stdio / SSE / Streamable HTTP，含 OAuth 2.1、resources、prompts，工具以 `mcp__<server>__<tool>` 形式桥接
- **扩展**：Hooks（`PreToolUse` / `PostToolUse` / `UserPromptSubmit` / `SessionStart` / `Stop`）、Skills、插件包（`commands` / `skills` / `hooks` / `mcpServers`）
- **记忆与上下文**：分层记忆文件（`MOGONG.md` / `AGENTS.md` / `CLAUDE.md`，支持 `@import`）、跨会话项目记忆（`/remember`）、CJK 感知的 token 估算、自动压缩与 `/compact`、`/cost`
- **会话**：只追加的 JSONL 日志、`-c` / `--resume`、历史搜索 `Ctrl+R`、回退 `/rewind`
- **中文优先**：默认中文界面与错误信息，`language` 配置或 `MOGONG_LANG=en` 切英文；文档中英双语

### 3. 轻量、可审计、安全默认

- 运行时依赖只有 `ink`、`react`、`zod`，加上两个宽度处理库，共 5 个；HTTP 与 SSE 用原生 `fetch` 手写，**没有厂商 SDK**
- **无遥测**，**BYOK**（自带 Key）
- 有副作用的操作默认要你确认：需要授权时 `y` 允许一次、`a` 本次会话总是允许、`n` 拒绝
- 项目现在有 29 个测试文件、两百多个用例，**测试不访问网络、不需要真实 Key**

---

## v0.2.0：一次「手感」大升级

v0.1.0 在 2026-12-30 发布，是一个能跑起来的 MVP。这次（2027-01-01）的 v0.2.0，重点几乎全在 TUI 上——它开始像一个**真正的终端产品**：

**对话记录压缩显示**

一轮里完成的工具调用和思考过程，折叠成一行固定格式的摘要：

```
✻ Thought for 6m 58s, searched for 7 patterns, ran 50 shell commands · 1 failed
```

仍在运行的工具照常显示实时标题、耗时和命令预览；助手正文保持可见。点一下或按 `Ctrl+O`，展开完整详情；再点一下，折回摘要。

**后台 Bash 命令（`Ctrl+B`）**

一条长命令在跑，你想先做别的？前台 Bash 运行时会显示 `(ctrl+b to run in background)`，按 `Ctrl+B` 把**同一个进程**挪到后台，模型立刻继续干活；它跑完后，墨工会在空闲时自动开启新一轮，把退出码、命令和输出尾部交给模型去读。

**TUI 渲染 Markdown**

助手回复不再是裸标记：标题、粗体斜体、行内代码、代码块、引用、列表（含任务列表和嵌套）、表格、链接，都渲染出来了。无语法时走原来的快路径，复制文本与渲染布局共用同一套坐标，行列完全对齐。

**可自定义键盘映射**

`~/.mogong/keybindings.json` 里写 `{ context, bindings }` 块就能改键，不同上下文（Global / Chat / Scroll / Task / Transcript / HistorySearch / Confirmation）分开配，`null` 解绑，`ctrl+c` / `ctrl+d` 保留。新增的交互包括：

- `Shift+Tab` 切换权限模式（default → acceptEdits → plan）
- `Alt+P` 模型选择器
- `Ctrl+R` 增量历史搜索
- `Ctrl+T` 显隐待办
- `Ctrl+L` 清屏重绘
- `Ctrl+O` 展开 / 折叠详情
- `Ctrl+B` 命令转入后台
- 鼠标拖选复制、右键再次复制、`Ctrl+V` 粘贴（多行粘贴折叠成占位符）
- `Ctrl+C` 在有选区时优先复制选区，不会误清输入框或退出程序

还有：应用内滚动视口 + `Jump to bottom` 提示、`✻ Cogitated for 5m 50s · done 7:41` 这样的回合结束行、`PageUp`/`PageDown` 与滚轮翻页。

**工程上也有两处值得一说**

- **源码结构重构**：UI 拆成模块（消息类型、逐消息视图、Markdown 解析与布局、Spinner、视图区、选区状态机、按键解析器），工具收进 `<Name>Tool/` 目录，旧扁平模块保留为 re-export 垫片——纯重构，行为不变。
- **版本号来自 git tag**：`vX.Y.Z` 标签成为版本的唯一真相来源；`npm run build` 从标签推导运行时版本写入 `dist/build-info.json`（标签之间的提交会显示 `X.Y.Z-dev.<commits>.<sha>[.dirty]`），`npm run version:check` 会在标签与 `package.json` 不一致时拒绝发布。

---

## 上手三步

**1. 安装**（目前需从源码构建，npm 包尚未发布）

```bash
git clone https://github.com/SagoraAI/mogong.git
cd mogong
npm install
npm run build
npm link          # 之后即可全局使用 mogong 命令
```

要求 Node.js ≥ 20；Linux / macOS 原生可用，Windows 有 cmd.exe 兼容实现与 CI 覆盖，WSL 也可以用。

**2. 配一个 Key**

```bash
export DEEPSEEK_API_KEY=sk-...
```

**3. 跑**

```bash
mogong
```

### 不想配 Key？先用 mock 看一眼

`mock` 是脚本化的假模型，回放一段预设对话，离线就能看到 TUI 和工具调用效果：

```bash
mkdir -p /tmp/mogong-demo/.mogong
cat > /tmp/mogong-demo/.mogong/settings.json <<'EOF'
{ "provider": "mock", "providers": { "mock": { "type": "mock", "script": [{ "text": "你好，我是墨工。" }] } } }
EOF
cd /tmp/mogong-demo && mogong -p "打个招呼"
```

---

## 它**不**做什么

说实话比吹牛重要，这几条是项目的明确非目标：

- **不接 Anthropic（Claude）API**：不实现 Anthropic Messages API 适配器，不依赖 `@anthropic-ai/sdk`
- **不绑定任何模型厂商**：内置预设只是配置模板，可随意覆盖
- **不做 IDE 插件本体 / 服务器版**：一期只做终端，但事件流设计上可被 IDE / Web 复用（`stream-json` 与 ACP 已经在往这个方向铺路）
- **不卖 token 套餐、不做云托管**：社区项目，BYOK 或本地模型
- **禁止商用**：MIT-NC 许可，允许个人、教育、学术研究与非营利使用

---

## 适合谁

| 你是谁 | 为什么值得试 |
|---|---|
| 用国产模型 API 的个人开发者 | 用 DeepSeek / Qwen / GLM / Kimi，不绑死一家，也不绑死一个工具 |
| 本地模型用户（Ollama / vLLM / LM Studio） | 隐私敏感、离线可用、零 API 成本 |
| 小团队 / 企业内网 | 自托管、可审计、权限规则与 hooks 都能配置 |
| 开源贡献者 / 模型厂商适配者 | 接入自家模型，很多时候只是写一个 profile |

---

## 参与进来

这是一个社区项目，欢迎 issue 和 PR：

- 反馈 bug、吐槽手感
- 提交新的厂商预设
- 分享 OpenAI 兼容端点的适配经验（`docs/providers.cn.md` 有完整指南）
- 补充文档与示例（英文 `*.md` 与中文 `*.cn.md` 保持同步）
- 开发侧：`npm run dev` / `npm run lint` / `npm run typecheck` / `npm test` / `npm run demo:cast`

仓库：**github.com/SagoraAI/mogong**

---

> 墨工 v0.2.0：一套循环，接所有兼容模型。
> 项目仍处在很早期——第 0.2 版，很多东西还在设计文档里往下走。但如果你也曾为「手里几十个 Key，却找不到一个顺手的终端 Agent」而犯难，现在就值得装一下试试。
