# 3. 产品架构

> 墨工 Mogong 设计文档 · 第 3 篇（共 7 篇）· v0.2（2026-12-30）· [返回文档索引](index.cn.md) · [English](03-product-architecture.md) · 章节编号全文档连续（§3.x）

## 3.1 产品形态总览

```
                       ┌──────────────────────────────────┐
                       │        墨工 Mogong（产品）         │
                       └──────────────────────────────────┘
         ┌──────────────────────┬──────────────────────────┐
         │     交互式终端 TUI     │     headless 自动化        │
         │  mogong                │  mogong -p ... --output-   │
         │  对话 · 审批 · 状态栏  │  format text|json          │
         └──────────────────────┴──────────────────────────┘
           产品能力（同一套核心，两个入口均可用）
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

| 产品面 | 载体 | 说明 |
|---|---|---|
| 交互会话 | TUI | 对话、工具过程、审批、状态栏、待办 |
| 非交互 | `-p` / `--output-format` | 脚本、CI、管道 |
| 命令 | `/help` 等内建 + `.mogong/commands/*.md` | 会话内快捷操作与团队提示词模板 |
| 配置 | `~/.mogong/settings.json`、`.mogong/settings.json`、`.mogong/settings.local.json`、`.mcp.json` | 模型、权限、hooks、MCP |
| 项目约定 | `MOGONG.md`（兼容 `AGENTS.md` / `CLAUDE.md`） | 项目与全局记忆 |
| 扩展点 | Hooks、MCP server、Provider profile、自定义命令 | 给个人与团队定制 |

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
[ 输入框 ]          光标编辑、退格、上下历史、Ctrl+C 中断/清空/退出、Ctrl+D 退出
[ 状态栏 ]          ✻ mogong v0.1.0 · deepseek/deepseek-flash · default ｜ ↑12.3k ↓1.2k · ctx 4% · ab12cd
[ 动态区 ]          进行中的流式文本/思考、运行中的工具（Bash 显示 `● description` + `⎿ $ command`）、实时运行状态行（`动词… (Ns · ↓ N tokens · 思考 Ns)`）、spinner（esc 中断）
[ 转录视口 ]        应用内可滚动的历史区：用户消息、助手消息、工具调用、待办、系统通知；PgUp/PgDn、滚轮、Ctrl+Home/Ctrl+End 滚动；上滚时输入框上方显示「回到底部 · Ctrl+End」提示（含新消息数）
```

### 3.3.2 信息展示规范

| 元素 | 展示 |
|---|---|
| 用户消息 | `❯ 文本`（cyan 前缀） |
| 助手消息 | 正文；若有思考，上方弱化显示 `✻ 思考摘要（截断）` |
| 工具调用 | `● 名称(摘要)`；完成绿色/失败红色/被拒灰色；结果预览最多 3 行，前缀 `⎿ `，限 120 字符/行；带耗时 |
| 待办 | `☐ pending / ◐ in_progress / ☑ completed` |
| 系统通知 | info（灰）/ warn（黄）/ error（红） |
| 审批框 | 标题 `需要授权：Tool(摘要)`，原因一行，选项 `[y] 允许一次  [a] 总是允许  [n] 拒绝` |
| 状态栏 | 模型 · provider · 模式 ｜ 输入/输出 token · 上下文 % · 会话号 · spinner |

### 3.3.3 无头模式约定

- `text`：正文流式写 **stdout**；工具开始/结束、压缩、notice 写 **stderr**
- `json`：stdout 仅在结束时输出单个 JSON 对象；过程日志写 stderr
- 退出码：成功 0；运行出错 1；参数/配置错误 1（stderr 报错）

## 3.4 扩展产品体系

| 扩展 | 配置位置 | 使用者 |
|---|---|---|
| Provider profile | `settings.json` 的 `providers.<name>` | 个人 / 团队 |
| 权限规则 | `settings.json` 的 `permissions`、CLI 参数、会话内 `a` | 个人 / 团队 |
| Hooks | `settings.json` 的 `hooks` | 团队（格式化、检查、通知） |
| MCP server | `settings.json` 的 `mcpServers`、项目 `.mcp.json` | 个人 / 团队 |
| 自定义命令 | `.mogong/commands/*.md`、`~/.mogong/commands/*.md` | 个人 / 团队 |
| 项目记忆 | `MOGONG.md`（兼容 `AGENTS.md`、`CLAUDE.md`） | 团队共享 |
| Web 搜索 | `settings.webSearch` 或 `TAVILY_API_KEY` / `BRAVE_API_KEY` | 个人 |
| 跨会话项目记忆 | `~/.mogong/projects/<key>/MEMORY.md`（`/remember` 写入） | 个人 |
| Skills | `.mogong/skills/<name>/SKILL.md`、`~/.mogong/skills/`、插件目录 | 个人 / 团队 |
| 插件包 | `~/.mogong/plugins/<name>/`、`.mogong/plugins/<name>/`（`plugin.json`）；`mogong plugin add/search/remove` | 个人 / 团队 |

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
└── projects/<basename>-<hash>/
    ├── MEMORY.md             跨会话项目记忆（/remember）
    └── <sessionId>.jsonl     会话日志（追加式）
```

## 3.6 竞品与生态位

| 项目 | 归属 | 定位差异 |
|---|---|---|
| 闭源商业编码 Agent | 各模型厂商 | 绑定单一厂商的 API 与订阅，模型选择受限；墨工厂商中立，面向兼容协议与本地模型 |
| OpenCode | Anomaly/SST | 全功能平台（客户端/服务器/桌面）；墨工更轻、中英双语、聚焦终端 |
| Qwen Code / Kimi Code / MiMo Code | 模型厂商 | 服务自家模型与套餐；墨工厂商中立，所有厂商平等作为 profile |
| 开源转发 / 代理工具 | 社区 | 转发器而非完整 Agent；墨工是完整 Agent |

---
