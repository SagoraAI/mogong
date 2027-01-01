# 3. 产品架构

> 墨工 Mogong 设计文档 · 第 3 篇（共 7 篇）· v0.3.0（2027-01-01）· [返回文档索引](index.cn.md) · [English](03-product-architecture.md) · 章节编号全文档连续（§3.x）

## 3.1 产品形态总览

```
                       ┌──────────────────────────────────┐
                       │        墨工 Mogong（产品）         │
                       └──────────────────────────────────┘
         ┌──────────────────────┬──────────────────────────┐
         │  交互式终端 TUI        │  headless 自动化           │
         │  mogong                │  mogong -p ...             │
         │  对话 · 审批 · 状态栏  │  --output-format           │
         │  折叠摘要 + 明细       │  text|json|stream-json     │
         └──────────────────────┴──────────────────────────┘
        ┌──────────────────────────────────────────────────┐
        │  ACP 服务端  mogong acp（供编辑器 / IDE 接入）   │
        └──────────────────────────────────────────────────┘
           产品能力（同一套核心，三个入口均可用）
   ┌──────────────┬──────────────┬──────────────┬───────────────┐
   │ 模型接入      │ 编码工具      │ 安全与权限    │ 上下文/记忆    │
   │ 预设+自定义   │ 10 内置+MCP   │ 模式+规则+审批 │ 记忆文件+压缩  │
   ├──────────────┼──────────────┼──────────────┼───────────────┤
   │ 扩展          │ 会话          │ 配置          │ 诊断           │
   │ Hooks/MCP/    │ 持久化/恢复   │ 分层settings  │ config/       │
   │ 子代理/插件    │ 列表          │ 环境变量/CLI  │ config/plugin │
   └──────────────┴──────────────┴──────────────┴───────────────┘
```

**用户接触的产品面**：

| 产品面   | 载体                                                                                           | 说明                               |
| -------- | ---------------------------------------------------------------------------------------------- | ---------------------------------- |
| 交互会话 | TUI                                                                                            | 对话、工具过程、审批、状态栏、待办 |
| 非交互   | `-p` / `--output-format`（`text` / `json` / `stream-json`）                                     | 脚本、CI、管道、IDE 事件消费       |
| ACP 服务端 | `mogong acp`（stdio NDJSON JSON-RPC）                                                          | 编辑器 / IDE 接入，与 TUI、`-p` 共用同一套事件流 |
| 命令     | `/help` 等内建 + `.mogong/commands/*.md`                                                       | 会话内快捷操作与团队提示词模板     |
| 配置     | `~/.mogong/settings.json`、`.mogong/settings.json`、`.mogong/settings.local.json`、`.mcp.json` | 模型、权限、hooks、MCP             |
| 项目约定 | `MOGONG.md`（兼容 `AGENTS.md` / `CLAUDE.md`）                                                  | 项目与全局记忆                     |
| 扩展点   | Hooks、MCP server、Provider profile、自定义命令                                                | 给个人与团队定制                   |

## 3.2 核心用户旅程

**A. 首次使用（三步）**

```
安装 (npm i -g mogong 或源码构建)
   → 配置凭据 (导出任一预设 Key，或在 settings.json 写 providers)
   → 运行 mogong → 自动探测 provider/model → 直接提问
（可选）/init 生成 MOGONG.md；/model 切换模型
```

**B. 一次完整任务（TUI）**

```
用户输入任务
  → 状态栏出现 spinner；助手思考/文本流式出现
  → 工具调用行：● Grep(...) → ● Read(...) → ● Edit(...)
  → 需要审批时审批框弹出：y 允许 / a 总是允许 / n 拒绝（可填原因）
  → ● Bash(npm test) → 通过 → 助手汇总结论
  → 输入框恢复；Ctrl+C 可随时中断
```

**C. 自动化（脚本/CI）**

```
mogong -p "任务" --output-format json --permission-mode acceptEdits --allowedTools "Bash(npm test:*)"
  stdout: {"result": "...", "session_id": "...", "usage": {...}, "num_turns": 3, "is_error": false}
  stderr: [tool] ... 过程日志
  exit code: 0 / 1
```

**D. 恢复与切换**

```
mogong -c                       继续最近会话
mogong -r ab12cd                按 id 前缀恢复
TUI 内 /resume latest / /clear / /compact / /model kimi/kimi-k2-turbo-preview
```

## 3.3 界面设计

### 3.3.1 TUI 布局

```
[ 审批框 ]          出现时替换输入框：工具名、摘要、原因、y/a/n 提示
[ Tip 提示 ]        输入框上方一行轮换提示 `Tip: ...` / `提示：...`（每 15 秒轮换）
[ 输入框 ]          光标编辑、退格、上下历史（Ctrl+R 历史搜索）、Shift+Tab 切换权限模式、Alt+P 模型选择、Ctrl+T 显隐待办、Ctrl+L 重绘、Ctrl+C 中断/清空/退出、Ctrl+D 退出
[ 状态栏 ]          ✻ mogong v0.2.0 · deepseek/deepseek-flash · default ｜ ↑12.3k ↓1.2k · ctx 4% · ab12cd
[ 动态区 ]          进行中的流式文本（折叠模式下不显示流式思考文本）、运行中的工具（`● description · 4m 19s` + `  ⎿  $ command` 多行命令预览，超过 5 行或超宽时末行 `… (用时)`，下方 `     (ctrl+b to run in background)` 提示可按 Ctrl+B 转入后台）、实时运行状态行（`✽ 动词… (4m 19s · ↓ 86.1k tokens · 思考 Ns)`，star 帧动画 `/ · ✢ ✳ ✶ ✻ ✽`）、spinner（esc 中断）
[ 转录视口 ]        应用内可滚动的历史区：用户消息、助手正文、回合活动行、后台命令完成通知、待办、系统通知；默认以折叠式会话显示（同回合已完成的工具调用与思考合并成一行活动行，运行中的工具实时显示在活动行下方）；左键单击转录区任意位置或 Ctrl+O 展开为明细（每条工具调用/思考，含中间过程正文）；明细形态下点击可展开条目可单独展开/收起，点击其他位置或再按 Ctrl+O 回到折叠形态；PgUp/PgDn、滚轮、Ctrl+Home/Ctrl+End 滚动；上滚时输入框上方显示「回到底部 · Ctrl+End」提示（含新消息数）
```

### 3.3.2 信息展示规范

| 元素                       | 展示                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 用户消息                   | `❯ 文本`（cyan 前缀）                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 回合活动行（默认折叠显示） | 两个空格缩进的单行，**固定英文文案、不随界面语言翻译**：`  Thought for 2m 55s, ran 1 shell command`；完整格式 `  Thought for 7m 0s, edited 1 file, searched for 2 patterns, read 1 file, listed 1 directory, called 1 tool, ran 1 shell command · 1 failed`（子句 `, ` 连接、单复数正确、仅首子句首字母大写）；当前回合运行中不弱化、结束后弱化，失败计数红色；折叠形态隐藏中间过程的助手正文（仅保留最终正文）。左键单击转录区任意位置或 Ctrl+O 展开明细 |
| 回合完成行                 | 最终回复之后空一行显示弱化单行：`✻ Cogitated for 5m 50s · done 7:41`——`✻` + 完成动词（`Baked/Brewed/Churned/Cogitated/Cooked/Crunched/Sautéed/Worked` 按回合种子确定性选取）+ `for <本回合耗时>` + ` · done <完成时刻 H:MM>`（24 小时制）；回合正常完成或达到 max_turns 时出现，中断/出错不显示                                                                                                                                                                                  |
| 后台命令通知               | 顶格单行：`Background command "Run steady baseline and timers A/B" completed (exit code 0)` / `Background command "Wait for steady A/B completion" failed with exit code 1`（不缩进，打断活动行分组）；后台命令完成且空闲时会自动开启下一轮把结果交给模型（不显示 ❯ 用户消息）                                                                                                                                                                                                   |
| 助手消息                   | 正文按 Markdown 渲染（标题去掉 `#` 并加粗，h1 斜体+下划线；`**粗体**`、`*斜体*`、`` `行内代码` `` 黄色、代码块灰色、列表 `- `/`1. `（任务列表 `☐`/`☑`，支持嵌套与悬挂缩进）、引用 `│ ` 斜体、表格对齐渲染、链接青色下划线只显示文字；不支持删除线；块之间空行；纯文本无语法时走原样快速路径；流式输出中同样渲染）；展开明细后若有思考，上方弱化显示单行 `✻ 思考摘要`（按终端宽度截断为一行，超出时末尾带 `… (ctrl+o 展开)`），点击该行（或 Ctrl+O）展开/收起完整思考             |
| 工具调用（展开明细后）     | `● 名称(摘要)`；完成绿色/失败红色/被拒灰色；后台化的 Bash 结果预览为 `Running in the background`；Bash 结果不显示 `Exit code: 0` / `stdout:` / `stderr:` 样板（失败时保留 `Exit code: N`）；结果预览最多 3 行，首行前缀 `  ⎿  `、续行缩进 5 列，限 120 字符/行，被截断时末行显示 `…（共 N 行） (ctrl+o 展开)`；左键点击条目展开/收起完整输出；带耗时                                                                                                                             |
| 待办                       | `☐ pending / ◐ in_progress / ☑ completed`                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 系统通知                   | info（灰）/ warn（黄）/ error（红）                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 审批框                     | 标题 `需要授权：Tool(摘要)`，原因一行，选项 `[y] 允许一次  [a] 总是允许  [n] 拒绝`                                                                                                                                                                                                                                                                                                                                                                                               |
| 状态栏                     | 模型 · provider · 模式 ｜ 输入/输出 token · 上下文 % · 会话号 · spinner                                                                                                                                                                                                                                                                                                                                                                                                          |

### 3.3.3 快捷键

| 按键                                        | 动作                                                                                                      |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `Enter` / 行尾 `\` + `Enter`                | 发送 / 换行（多行输入）                                                                                   |
| `Tab` / `↑` `↓`                             | 补全 slash 命令 / 历史输入                                                                                |
| `Shift+Tab`                                 | 权限模式循环：`default → acceptEdits → plan → default`（状态栏显示当前模式）                              |
| `Alt+P`（meta+p）                           | 打开模型选择器                                                                                            |
| `Ctrl+R`                                    | 历史搜索：输入关键字增量过滤，`Ctrl+R` 下一条，`Esc`/`Tab` 接受，`Enter` 执行，`Ctrl+C` 取消              |
| `Ctrl+T`                                    | 显示/隐藏待办列表                                                                                         |
| `Ctrl+L`                                    | 清屏并重绘整帧                                                                                            |
| `Ctrl+O`                                    | 折叠/明细（transcript）视图切换；左键单击转录区任意位置同效                                               |
| `Ctrl+E`（明细视图）                        | 全部展开 ↔ 折叠预览；`Esc` 或 `q`（输入为空时）退出明细视图                                               |
| `Ctrl+B`                                    | 把当前前台 Bash 转入后台（运行中提示 `(ctrl+b to run in background)`；tmux 内为 `ctrl+b ctrl+b (twice)`） |
| `Ctrl+C` / `Ctrl+Shift+C`                   | 有选区时复制选区（`Ctrl+C` 同时清除选区）；空闲无选区清空输入/再按退出；运行中中断                        |
| `Ctrl+V` / 右键                             | 粘贴剪贴板（多行折叠为占位符）                                                                            |
| `PgUp`/`PgDn`、滚轮、`Ctrl+Home`/`Ctrl+End` | 滚动转录视口 / 到顶 / 到底                                                                                |
| 鼠标左键拖动 / 右键                         | 拖选松开复制 / 有选区时复制、无选区时粘贴                                                                 |

键位可在 `~/.mogong/keybindings.json` 自定义（格式：`[{ "context": "Global", "bindings": { "ctrl+t": "app:toggleTodos", ... } }]`，值为 `null` 表示解绑；`ctrl+c`/`ctrl+d` 为保留键不可改；支持 `ctrl`/`alt`/`meta`/`shift` 修饰、`esc`/`return`/`space`/方向键别名及空格分隔的多键和弦；非法条目会忽略并在加载时给出警告）。

### 3.3.4 无头模式约定

- `text`：正文流式写 **stdout**；工具开始/结束、压缩、notice 写 **stderr**
- `json`：stdout 仅在结束时输出单个 JSON 对象；过程日志写 stderr
- `stream-json`：stdout 逐行输出 NDJSON 事件（每条一行 JSON），供脚本 / IDE 增量消费；过程日志仍写 stderr
- 退出码：成功 0；运行出错 1；参数/配置错误 1（stderr 报错）

## 3.4 扩展产品体系

| 扩展             | 配置位置                                                                                                   | 使用者                     |
| ---------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------- |
| Provider profile | `settings.json` 的 `providers.<name>`                                                                      | 个人 / 团队                |
| 权限规则         | `settings.json` 的 `permissions`、CLI 参数、会话内 `a`                                                     | 个人 / 团队                |
| Hooks            | `settings.json` 的 `hooks`                                                                                 | 团队（格式化、检查、通知） |
| MCP server       | `settings.json` 的 `mcpServers`、项目 `.mcp.json`                                                          | 个人 / 团队                |
| 自定义命令       | `.mogong/commands/*.md`、`~/.mogong/commands/*.md`                                                         | 个人 / 团队                |
| 项目记忆         | `MOGONG.md`（兼容 `AGENTS.md`、`CLAUDE.md`）                                                               | 团队共享                   |
| Web 搜索         | `settings.webSearch` 或 `TAVILY_API_KEY` / `BRAVE_API_KEY`                                                 | 个人                       |
| 跨会话项目记忆   | `~/.mogong/projects/<key>/MEMORY.md`（`/remember` 写入）                                                   | 个人                       |
| Skills           | `.mogong/skills/<name>/SKILL.md`、`~/.mogong/skills/`、插件目录                                            | 个人 / 团队                |
| 插件包           | `~/.mogong/plugins/<name>/`、`.mogong/plugins/<name>/`（`plugin.json`）；`mogong plugin add/search/remove` | 个人 / 团队                |

## 3.5 数据与配置产物

```
用户项目/
├── MOGONG.md                 项目记忆（可入库）
├── .mcp.json                 MCP server 配置（可入库）
└── .mogong/
    ├── settings.json         项目配置（可入库）
    ├── settings.local.json   本地覆盖（gitignore）
    ├── commands/*.md         项目自定义命令
    ├── skills/<name>/SKILL.md 项目 Skills
    └── plugins/<name>/        项目插件（plugin.json）

~/.mogong/
├── settings.json             全局配置
├── MOGONG.md                 全局记忆
├── commands/*.md             全局自定义命令
├── skills/<name>/SKILL.md    用户 Skills
├── plugins/<name>/           用户插件（plugin.json）
├── mcp-auth/*.json           MCP OAuth 令牌缓存（0600）
├── keybindings.json          自定义键位（{ context, bindings } 块）
└── projects/<basename>-<hash>/
    ├── MEMORY.md             跨会话项目记忆（/remember）
    └── <sessionId>.jsonl     会话日志（追加式）
```

## 3.6 竞品与生态位

| 项目                              | 归属        | 定位差异                                                                      |
| --------------------------------- | ----------- | ----------------------------------------------------------------------------- |
| 闭源商业编码 Agent                | 各模型厂商  | 绑定单一厂商的 API 与订阅，模型选择受限；墨工厂商中立，面向兼容协议与本地模型 |
| OpenCode                          | Anomaly/SST | 全功能平台（客户端/服务器/桌面）；墨工更轻、中英双语、聚焦终端                |
| Qwen Code / Kimi Code / MiMo Code | 模型厂商    | 服务自家模型与套餐；墨工厂商中立，所有厂商平等作为 profile                    |
| 开源转发 / 代理工具               | 社区        | 转发器而非完整 Agent；墨工是完整 Agent                                        |

---
