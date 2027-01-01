# 5. 技术架构

> 墨工 Mogong 设计文档 · 第 5 篇（共 7 篇）· v0.3.0（2027-01-01）· [返回文档索引](index.cn.md) · [English](05-technical-architecture.md) · 章节编号全文档连续（§5.x）

## 5.1 总体分层架构

```
┌────────── 入口层 (src/cli.ts) ───────────────────────────────┐
│  参数解析 · 配置加载与合并 · 引导                            │
│  子命令：sessions / config / mcp / plugin / acp              │
└──┬──────────────────────┬─────────────────┬──────────────────┘
   │                      │                 │
   Ink TUI                headless          ACP server
   (ui/app.tsx)           (ui/print.ts)     (acp/server.ts)
   - 应用内滚动视口       - text / json /   - session/update
     （折叠 ↔ 明细）        stream-json 输出 - 供 IDE 接入
   - 审批框/输入框/状态栏 - 工具日志走 stderr
   │                      │                 │
   └─── 三者都只消费 AgentEvent 流 ──┘
┌──▼──────────────────────▼─────────────────▼──────────────────┐
│                Agent Runtime (agent/runtime.ts)             │
│  持有：history · usage 统计 · provider/model · 权限 · 工具   │
│  方法：send(prompt) → AgentEvent* · compact() · abort()      │
│        switchModel() · reset() · loadSession()              │
│                                                             │
│  ┌───────────────┐ ┌───────────────┐ ┌───────────────────┐  │
│  │ Agent Loop    │ │ Context       │ │ Session Store     │  │
│  │ (loop.ts)     │ │ (context.ts / │ │ (session/store.ts)│  │
│  │ turn 状态机    │ │  compaction)  │ │ JSONL 追加日志     │  │
│  ├───────────────┤ ├───────────────┤ ├───────────────────┤  │
│  │ Tool Registry │ │ Permission    │ │ Hook Runner       │  │
│  │ (tools/*)     │ │ Engine        │ │ (hooks/runner.ts) │  │
│  └───────────────┘ └───────────────┘ └───────────────────┘  │
└──────┬────────────────────┬─────────────────────────────────┘
       │                    │
┌──────▼─────────┐  ┌───────▼──────────┐  ┌──────────────────┐
│ Provider 层     │  │ MCP Manager      │  │ Config 层         │
│ providers/*     │  │ mcp/client.ts    │  │ config/settings  │
│ 统一 Provider   │  │ stdio JSON-RPC   │  │ 分层 + 预设 + 合并 │
│ 接口            │  │ → mcp__srv__tool │  │ config/presets   │
└────────────────┘  └──────────────────┘  └──────────────────┘
```

依赖方向以自上而下为主：`ui → agent → {providers, tools, permissions, hooks, mcp, session, config} → core`，`core` 不依赖其他模块。已知的跨层例外（均不含运行时循环）：`providers` 在运行时用到 `config/settings`（`resolveApiKey` / `isLocalBaseUrl`），不只 type-only；`config/settings` 依赖 `i18n` 并 type-only 引用 `mcp/oauth`；`mcp` 复用 `providers/sse` 的 `parseSSE`、依赖 `tools/types` 与 type-only 的 `commands/registry`；`tools` 与 `agent` 都依赖 `tasks/background`，`agent` 另依赖 `plugins/registry`；`ui` 除 `agent` 外还直接依赖 `tools`（工具结果渲染）、`permissions`、`commands`、`tasks`、`config`、`utils`。`agent` 不 import `mcp`，因此不存在 `agent ↔ mcp` 的循环。`AgentEvent` 的消费者共有三个：TUI、headless（`ui/print.ts`）与 ACP 服务端（`acp/server.ts`）。

## 5.2 核心数据模型（`src/core/`）

### 5.2.1 消息与内容块

```ts
type Role = 'user' | 'assistant';

type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; thinking: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown>; rawArguments?: string }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean };

interface Message {
  role: Role;
  content: ContentBlock[];
}
```

- 规范模型只有 `user` / `assistant` 两种角色。工具结果放在 **user 消息的 `tool_result` 块**里，与原 assistant 消息中的 `tool_use` 一一对应
- `thinking` 块保存模型返回的推理内容，仅用于展示与同端点回传，不强制
- `rawArguments`：当上游返回的工具参数不是合法 JSON 对象时，`input` 置 `{}` 并把原文放这里，循环据此直接回一条“参数 JSON 非法”的工具错误，**绝不带着空参执行工具**

### 5.2.2 Provider 接口与流式事件

```ts
type StopReason = 'end_turn' | 'tool_use' | 'max_tokens' | 'stop_sequence' | 'refusal' | 'error';

interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
}

type StreamEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'thinking_delta'; text: string }
  | { type: 'tool_use_start'; id: string; name: string }
  | { type: 'done'; message: Message; stopReason: StopReason; usage: Usage };

interface ChatRequest {
  model: string;
  system: string;
  messages: Message[];
  tools: ToolSpec[];
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
}

interface Provider {
  readonly id: string;
  readonly defaultModel: string;
  stream(req: ChatRequest): AsyncIterable<StreamEvent>;
}
```

约定：每个 `stream()` 恰好产出一条 `done` 事件，其中 `message` 是适配器已经**组装完毕**的完整 assistant 消息（文本、思考、工具调用参数都已解析好）；循环与 UI 不需要自己做 JSON 拼接。错误通过抛出 `ProviderError`（带 `status`、`retryable`、`provider`）表达；用户中断抛 abort 类错误（`isAbortError` 判定）。

## 5.3 Provider 抽象层（`src/providers/`）

### 5.3.1 为什么要“OpenAI 兼容协议优先”

- 国内 DeepSeek、通义千问（DashScope 兼容模式）、智谱 GLM、Kimi、MiniMax、SiliconFlow、火山方舟，国外 OpenAI、OpenRouter，本地 Ollama、vLLM、LM Studio 全都提供 `/chat/completions` + SSE 流式 + `tools` / `tool_calls`
- 换厂商 = 改 profile 配置；新增一种原生协议 = 新增一个 `Provider` 实现，上层零改动
- 不引入 `openai` SDK：手写 SSE 解析约百行，重试、错误、请求体都在自己手里

### 5.3.2 Provider Profile 配置

```ts
interface ProviderProfile {
  type?: 'openai-compatible' | 'ollama' | 'ollama-native' | 'gemini' | 'mock'; // 默认 openai-compatible
  baseUrl?: string; // 如 https://api.deepseek.com/v1
  apiKey?: string; // 直接写 key（不推荐入库）
  apiKeyEnv?: string; // 从环境变量读 key，如 DEEPSEEK_API_KEY
  model?: string; // 该 provider 的默认模型
  models?: string[]; // 供 /model 展示的候选模型
  contextWindow?: number;
  maxTokens?: number; // 单次回复上限，默认 8192
  temperature?: number;
  streamUsage?: boolean; // 是否发 stream_options.include_usage，默认 true
  maxTokensField?: 'max_tokens' | 'max_completion_tokens'; // 默认 max_tokens
  headers?: Record<string, string>;
  extraBody?: Record<string, unknown>; // 合并进请求体
  scriptPath?: string; // 仅 mock
  script?: MockTurn[]; // 仅 mock
  timeoutMs?: number;
}
```

API Key 解析顺序：`profile.apiKey` → `env[profile.apiKeyEnv]` → `env.MOGONG_API_KEY` → 本地地址（localhost/127.0.0.1）免鉴权。

### 5.3.3 内置预设（`config/presets.ts`）

| 名称          | 别名              | 默认 baseUrl                                        | Key 环境变量          | 默认模型                  |
| ------------- | ----------------- | --------------------------------------------------- | --------------------- | ------------------------- |
| `deepseek`    | —                 | `https://api.deepseek.com/v1`                       | `DEEPSEEK_API_KEY`    | `deepseek-flash`          |
| `qwen`        | `dashscope`       | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `DASHSCOPE_API_KEY`   | `qwen-plus`               |
| `zhipu`       | `glm`、`bigmodel` | `https://open.bigmodel.cn/api/paas/v4`              | `ZHIPUAI_API_KEY`     | `glm-4.6`                 |
| `kimi`        | `moonshot`        | `https://api.moonshot.cn/v1`                        | `MOONSHOT_API_KEY`    | `kimi-k2-turbo-preview`   |
| `minimax`     | —                 | `https://api.minimaxi.com/v1`                       | `MINIMAX_API_KEY`     | `MiniMax-M2`              |
| `siliconflow` | —                 | `https://api.siliconflow.cn/v1`                     | `SILICONFLOW_API_KEY` | `deepseek-ai/DeepSeek-V3` |
| `openrouter`  | —                 | `https://openrouter.ai/api/v1`                      | `OPENROUTER_API_KEY`  | 需自填                    |
| `openai`      | —                 | `https://api.openai.com/v1`                         | `OPENAI_API_KEY`      | 需自填                    |
| `gemini`      | —                 | `https://generativelanguage.googleapis.com`         | `GEMINI_API_KEY`      | `gemini-2.5-pro`          |
| `ollama`      | —                 | `http://localhost:11434/v1`                         | 免鉴权                | 需自填                    |
| `mock`        | —                 | —                                                   | —                     | `mock`                    |

> 预设只是模板：用户 `settings.providers.<name>` 与预设逐字段合并（用户优先）。`ollama` 预设走 `/v1` 兼容端点；原生适配器已内置：`type: "ollama-native"`（Ollama `/api/chat`，NDJSON）与 `type: "gemini"`（Gemini `generateContent`，SSE，即 `gemini` 预设）。端点兼容性与实测结果见 [providers.cn.md](providers.cn.md)。

**Provider 选择顺序**：`--provider` > `MOGONG_PROVIDER` > `settings.provider` > 自动探测（配置里有 key 的 profile，或环境中出现预设的 Key 环境变量）。  
**模型选择顺序**：`--model` > `MOGONG_MODEL` > `settings.model` > `profile.model`。两者缺失时给出带示例的 `ConfigError`。字面量 `default` 是别名，表示“使用默认模型”：在每一层都会被跳过并继续回退，最终落到 provider 的预设默认模型（如 `deepseek` → `deepseek-flash`），不会作为真实模型名发给接口。运行时 `/model default` 切回默认模型；`/model` 选择器在该 provider 有默认模型时会列出 `default (<解析后的模型>)` 一项。别名生效时，TUI banner、状态栏和 `/model` 输出均显示 `default (<解析后的模型>)`（如 `deepseek/default (deepseek-flash)`），与选择器一致；`mogong config` 输出 `resolved.modelAlias`。

### 5.3.4 OpenAI 兼容适配器（`providers/openai.ts` + `providers/sse.ts`）

**协议映射**：

```jsonc
{
  "model": "...",
  "messages": [
    { "role": "system", "content": "..." },
    // 规范化消息 → 协议消息：
    // assistant: { role:"assistant", content: 文本|null, tool_calls:[{id,type:"function",function:{name,arguments}}] }
    // user:      先为每个 tool_result 输出 { role:"tool", tool_call_id, content }
    //            再把文本输出为 { role:"user", content }
  ],
  "stream": true,
  "stream_options": { "include_usage": true },
  "tools": [{ "type": "function", "function": { "name", "description", "parameters": 输入 JSON Schema } }],
  "max_tokens": 8192
  // ..., extraBody 最后合并，可覆盖以上任意字段
}
```

**流式解析与容错**（详见 4.4 矩阵）：按 `tool_calls[].index` 累积分片、`reasoning_content`/`reasoning` 识别、`rawArguments` 保护、usage 读取与兜底、`finish_reason` 映射、空响应报错、重试（429/408/409/5xx/网络错误最多 2 次，指数退避 + 抖动，尊重 `retry-after`，流中途不重试）、HTTP 错误（401/404/429 给出中文指引并附响应片段）。

**SSE 解析器**（`sse.ts`）：按 SSE 规范处理 `data:` / `event:` 字段、`:` 注释行、`\r\n`、多行 data、流结束时无空行收尾、UTF-8 跨 chunk 解码、`data: [DONE]` 终止。

### 5.3.5 原生适配器（Ollama 原生 / Gemini）、Ollama 兼容端点与 Mock

- **ollama**：`type: 'ollama'` 复用 OpenAI 兼容适配器，补默认 `baseUrl=http://localhost:11434/v1`，免鉴权
- **ollama-native**（`providers/ollama.ts`）：Ollama 原生 `/api/chat`，默认 `baseUrl=http://localhost:11434`；NDJSON 流式（`message.thinking` → 思考增量、`message.content` → 文本、`message.tool_calls` 对象参数 → tool_use、`prompt_eval_count`/`eval_count` → usage）；历史消息中 tool 结果通过 `tool_name` 关联工具名
- **gemini**（`providers/gemini.ts`）：Gemini 原生 `v1beta/models/<model>:streamGenerateContent?alt=sse`，`x-goog-api-key` 鉴权；`systemInstruction`、`functionDeclarations` / `functionResponse`（按 tool_use id 映射工具名）；`thought: true` 片段 → 思考增量；`usageMetadata` → usage；`finishReason` 映射到 `StopReason`
- **mock**：脚本化假模型，按 `script`（或 `scriptPath` 指向的 JSON 文件）逐轮吐文本 / 思考 / tool_use，脚本耗尽后重复最后一轮；用于端到端测试、离线演示、CI

## 5.4 Agent 运行时与循环（`src/agent/`）

### 5.4.1 Runtime 职责（`runtime.ts`）

| 成员                                      | 说明                                                                               |
| ----------------------------------------- | ---------------------------------------------------------------------------------- |
| `send(prompt)`                            | async generator，产出 `AgentEvent`；内部执行 UserPromptSubmit hook、落盘、调用循环 |
| `abort()`                                 | 中断当前运行（AbortController）                                                    |
| `compact(instructions?)`                  | 手动压缩历史并落盘 compact 事件                                                    |
| `reset()`                                 | `/clear`：清空历史、新建会话文件、重置用量                                         |
| `switchModel(providerName, model)`        | `/model`：热切换 provider/model（重建 profile/Provider）                           |
| `loadSession(filePath)`                   | `/resume`：从 JSONL 重建历史与会话                                                 |
| `history` / `usage` / `contextEstimate()` | 供状态栏、`/cost`、压缩判定使用                                                    |
| `runSubagent(req)`                        | 供 `Task` 工具调用，独立上下文跑一个子循环                                         |
| `approver`                                | 可赋值的审批回调（TUI 挂交互式，print 模式用非交互式）                             |

### 5.4.2 AgentEvent 事件流

```ts
type AgentEvent =
  | { type: 'turn_start'; turn: number }
  | { type: 'text_delta'; text: string }
  | { type: 'thinking_delta'; text: string }
  | { type: 'message'; message: Message; stopReason: StopReason; usage: Usage }
  | { type: 'tool_start'; id: string; name: string; input: unknown; summary: string }
  | { type: 'permission_request'; id: string; name: string; summary: string; reason?: string }
  | { type: 'tool_end'; id: string; name: string; result: ToolResult; durationMs: number; denied?: boolean }
  | { type: 'todos'; todos: TodoItem[] }
  | { type: 'compact'; summary: string; dropped: number; usage?: Usage }
  | { type: 'notice'; level: 'info' | 'warn' | 'error'; text: string }
  | { type: 'done'; reason: 'completed' | 'max_turns' | 'aborted' | 'error'; turns: number };
```

### 5.4.3 Turn 状态机

```
用户输入
  │ UserPromptSubmit hook（可阻断 / 注入 additionalContext）
  │ append user 消息 → 落盘
  ▼
┌─→ turn_start
│   │ ① 估算上下文用量：超过 80% 窗口 → micro-compact → 仍超 → LLM 摘要压缩 → 落盘 compact 事件
│   │ ② provider.stream(system, history, tools)
│   │      text_delta / thinking_delta → 透传事件
│   │      done → assistant 消息（usage 归一化）
│   │ ③ append assistant 消息 → 落盘 → 发 message 事件
│   │ ④ 终止判定：
│   │      stopReason == refusal            → 结束（不执行任何工具）
│   │      无 tool_use 块                    → Stop hook → done('completed')
│   │      max_tokens 且带 tool_use          → 每个工具回“参数被截断”错误（不执行）
│   │ ⑤ 逐个执行工具（见 5.4.5）
│   │ ⑥ 汇总 tool_result 块为一条 user 消息 → 落盘
└───┴── 下一轮（直到 maxTurns 上限 → done('max_turns')）
```

### 5.4.4 Usage 归一化与成本

- 每个 `message` 事件的 `usage` 累加到 `runtime.usage` 并随消息条目落盘
- provider 未回报 usage 时本地估算兜底：`inputTokens = 估算(system + messages + tools)`，`outputTokens = 估算(assistant 消息)`
- `cost.ts` 内置常见模型单价表（美元 / 百万 token：输入、输出），`/cost` 展示累计 token 与估算费用；未知模型只显示 token

### 5.4.5 工具调用的执行与并发

同一条 assistant 消息里出现多个**只读、`concurrencySafe` 且权限直接放行（无需审批）**的工具调用时，它们作为一批并发执行（`Promise.all`），事件与 `tool_result` 按原工具顺序回放 / 回填；写操作、需要审批的调用以及参数被截断的调用保持串行。

单个工具调用：

```
tool_use 块
 1. 查找工具（未注册 → tool_result 错误，列出可用工具）
 2. 输入校验：rawArguments 非法 → 错误；tool.validate(input) 失败 → 错误（zod issues 拼出可读信息）
 3. PreToolUse hook（matcher 按工具名）→ 阻断则回错误结果
 4. 权限判定 permissions.check()
      allow → 继续
      ask   → 调用 approver（TUI 弹审批框；print 模式默认拒绝）
      deny  → 回错误结果 "Permission denied: reason"
 5. tool.execute(input, ctx)（带 signal；异常捕获成 is_error 结果）
 6. PostToolUse hook（观察 / 反馈）
 7. 发 tool_end 事件 → tool_result 块进入待汇总列表
```

**边界约定**：

| 场景              | 行为                                                                                                                                                                                           |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 用户中断（abort） | 未执行 / 执行中的工具全部补一条 `is_error: true`、内容为 “Interrupted by user” 的 `tool_result`，并落盘后再结束——保证历史对 OpenAI 协议始终合法（assistant.tool_calls 必须有配对的 tool 消息） |
| 模型调用异常      | `notice(error)` + `done('error')`；历史保持中断前状态，用户可重新输入                                                                                                                          |
| 工具抛出异常      | 捕获为 `tool_result(is_error)` 交还模型自我修正，不终止循环                                                                                                                                    |
| 未知 stopReason   | 无工具调用即视为结束                                                                                                                                                                           |

### 5.4.6 子代理（`Task` 工具）

- 参数：`{ description, prompt, subagent_type?: 'general-purpose' | 'explore' }`
- 子循环与主循环是同一个函数：全新历史 `[user(prompt)]`、独立的 system prompt（子代理不能向用户提问，必须自行完成并简报）
- 工具集：`general-purpose` = 除 `Task` 外的全部内置工具 + MCP 工具；`explore` = `Read / Glob / Grep / WebFetch / WebSearch`（只读）
- 共享主会话的权限引擎、审批回调、hooks、文件读取状态；子代理消息**不写入**主会话 JSONL，只把最终 assistant 文本作为 `Task` 的 `tool_result` 返回
- 子代理的 token 用量并入主 `usage`（追加一条 `usage` 日志条目）
- 嵌套深度最多 2 层；子循环 `maxTurns = 30`

## 5.5 工具系统（`src/tools/`）

### 5.5.1 Tool 接口与 `defineTool`

```ts
interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>; // 给模型的 JSON Schema（zod 自动生成）
  readOnly: boolean; // 只读 → 默认自动放行
  concurrencySafe: boolean;
  validate(input: unknown): { ok: true; value: any } | { ok: false; error: string };
  execute(input: any, ctx: ToolContext): Promise<ToolResult>;
  formatSummary?(input: any): string; // UI / 审批框摘要
  getResource?(input: any): string | undefined; // 权限规则匹配用（命令 / URL 等）
  getPaths?(input: any): string[]; // 涉及的路径（cwd 边界检查）
}

interface ToolContext {
  cwd: string;
  sessionId: string;
  signal?: AbortSignal;
  settings: Settings;
  fileState: FileStateTracker;
  todos: TodoList;
  spawnSubagent?(req: SubagentRequest): Promise<ToolResult>;
  fetchFn?: typeof fetch;
}
```

`defineTool({ name, description, schema: z.ZodType, readOnly, concurrencySafe, execute, ... })` 用 zod 生成 `inputSchema`（去掉 `$schema` 字段）并实现 `validate`。**一份 schema 同时是**：给模型的工具定义、运行时入参校验、权限资源提取、UI 摘要来源。MCP 桥接工具直接提供 JSON Schema 与原样透传的 `validate`。

### 5.5.2 内置工具一览

| 工具        | 输入（zod）                                                                                                                                  | 只读 | 行为要点                                                                                                                                                                                                                                               |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Read`      | `file_path`，`offset?`（起始行，1 基），`limit?`（默认 1500 行）                                                                             | ✓    | 带行号（`%6d\t`）；单行超 2000 字符截断；二进制（含 NUL）报错；目录报错；记录 mtime/大小到 `fileState`                                                                                                                                                 |
| `Write`     | `file_path`，`content`                                                                                                                       | ✗    | 自动建父目录；返回“新建/覆盖 + 字节数 + 行数”；更新 `fileState`                                                                                                                                                                                        |
| `Edit`      | `file_path`，`old_string`，`new_string`，`replace_all?`                                                                                      | ✗    | 精确字符串替换；要求**先 Read 过**且文件未被外部修改（mtime 一致）；`old_string` 必须唯一（除非 `replace_all`）；返回 diff 预览                                                                                                                        |
| `Bash`      | `command`，`timeout?`（毫秒，默认 120s，上限 600s），`description?`                                                                          | ✗    | `bash -c` 在 `cwd` 执行，独立进程组；超时 / 中断杀整组；stdout/stderr 各最多保留 30k 字符（首尾各半）；输出 `Exit code` + stdout + stderr；非零退出即 `is_error`；Windows 下改用 `cmd.exe /d /s /c`，杀进程树用 `taskkill /T /F`                       |
| `Glob`      | `pattern`，`path?`                                                                                                                           | ✓    | 自实现 glob→正则（`*`、`**`、`?`、`{a,b}`）；默认跳过 `node_modules/.git/dist/build/...`；按 mtime 倒序，最多 200 条                                                                                                                                   |
| `Grep`      | `pattern`（正则），`path?`，`glob?`，`output_mode?`（`content` / `files_with_matches` / `count`，默认 `files_with_matches`），`ignore_case?` | ✓    | 自实现遍历 + 正则逐行匹配；跳过二进制与忽略目录；最多 200 文件 / 500 条匹配                                                                                                                                                                            |
| `TodoWrite` | `todos: [{content, status: pending\|in_progress\|completed, activeForm?}]`                                                                   | ✓    | 更新会话待办，循环发 `todos` 事件；无需审批                                                                                                                                                                                                            |
| `Task`      | `description`，`prompt`，`subagent_type?`                                                                                                    | ✗    | 调 `ctx.spawnSubagent`，返回子代理最终报告                                                                                                                                                                                                             |
| `WebFetch`  | `url`                                                                                                                                        | ✓    | 仅 http(s)；HTML 去 script/style/标签并解码常见实体为纯文本；最多 50k 字符；超时与 `User-Agent`                                                                                                                                                        |
| `WebSearch` | `query`，`maxResults?`（1–10，默认取配置或 5）                                                                                               | ✓    | 可插拔搜索服务：`tavily`（POST + `api_key`）、`brave`（GET + `X-Subscription-Token`）、`custom`（POST `{query, max_results}` + 可选 Bearer）；`settings.webSearch` 或 `TAVILY_API_KEY` / `BRAVE_API_KEY` 自动探测；返回标题 / URL / 摘要，总长截断 15k |

> 路线图：`NotebookEdit`、Skills 加载工具、后台任务管理。

### 5.5.3 安全细节

- **路径安全**：`resolveInputPath` 展开 `~` 并相对 `cwd` 解析；写操作前用 `realpath`（新文件用父目录 realpath + 文件名）确保真实路径不逃出 cwd（由权限引擎升级为 ask）；`.git/` 与 `~/.mogong/` 写入被硬规则拒绝
- **读写一致性**：`FileStateTracker`（`file-state.ts`）记录每个文件 `mtimeMs/size`。`Edit` 未读先改 → 拒绝；读取后文件被外部改动 → 提示重新读取
- **Bash 进程管理**：`spawn('/bin/bash', ['-c', cmd], { detached: true })`，`process.kill(-pid, 'SIGKILL')` 杀整个进程组；注入 `MOGONG_SESSION_ID` 与 `settings.env`
- **输出上限**：所有工具结果有字符上限（30k–50k），超限截断并注明原始大小

## 5.6 权限系统（`src/permissions/`）

### 5.6.1 权限模式

| 模式                | 行为                                                              |
| ------------------- | ----------------------------------------------------------------- |
| `default`           | 只读工具自动放行；Write/Edit/Bash 等有副作用工具需审批            |
| `acceptEdits`       | 在 default 基础上自动放行 `Edit` / `Write`                        |
| `plan`              | 只读分析模式：非只读工具一律拒绝（提示 “plan mode is read-only”） |
| `bypassPermissions` | 除内置硬拒绝规则外全部放行（等同 yolo，谨慎使用）                 |

模式来源：`--permission-mode` > `MOGONG_PERMISSION_MODE` > `settings.permissions.defaultMode` > `default`。

### 5.6.2 规则语法

规则字符串：`Tool` 或 `Tool(spec)`，例如：

```
Read                        # 所有 Read 调用
Edit(src/**)                # 仅 src 目录下
Bash(git status:*)          # 以 "git status" 开头的命令（: 后缀表示前缀通配）
Bash(npm test:*)            # "npm test" 或 "npm test -- --watch"
mcp__github__create_issue   # MCP 工具全名
mcp__github__*              # 某 MCP server 的所有工具
mcp__github                 # 同上（无通配符时按前缀匹配）
```

**匹配语义**：

- 工具名：精确、`*`、或 glob（`*` 匹配任意字符）
- `Bash` 的 spec：`xxx:*` → 命令等于 `xxx` 或以 `xxx ` 开头；否则整条命令精确匹配（trim 后）
- 文件类工具（`Read/Write/Edit/Glob/Grep`）的 spec：路径通配符，相对 cwd 匹配；spec 以 `~` 或 `/` 开头时按绝对路径匹配；不含 `/` 的 pattern 同时匹配 basename
- 其他工具：spec 作为 glob 匹配 `JSON.stringify(input)`

规则来源：`settings.permissions.{allow,deny,ask}`（全局 + 项目 + 本地三层合并）、命令行 `--allowedTools` / `--disallowedTools`、会话内“总是允许”（`a`）。每条规则带 `source` 标签便于 `/permissions` 展示。

### 5.6.3 判定顺序（`engine.check`）

```
1. 内置硬拒绝：危险 Bash 命令（rm -rf / 或 ~、mkfs、dd of=/dev/…、写块设备、
   shutdown/reboot、fork 炸弹）、写 .git/、写 ~/.mogong/ 配置 —— deny
2. 用户 deny 规则命中 —— deny
3. 用户 ask 规则命中 —— ask
4. 用户 allow 规则命中 —— allow
5. 路径越界：getPaths() 中有真实路径在 cwd 之外 —— ask（"路径在工作目录之外"）
6. 模式默认：
   plan             → readOnly ? allow : deny("plan mode is read-only")
   bypassPermissions→ allow
   readOnly         → allow
   acceptEdits 且 Edit/Write → allow
   其他             → ask（"需要用户批准"）
```

引擎是纯函数式类 `PermissionEngine`（构造注入 cwd、规则、模式），不接触终端；审批通过 `Approver` 注入：

```ts
interface ApprovalRequest {
  toolName: string;
  input: unknown;
  summary: string;
  reason?: string;
}
interface ApprovalResponse {
  approved: boolean;
  always?: boolean;
  reason?: string;
}
type Approver = (req: ApprovalRequest) => Promise<ApprovalResponse>;
```

- TUI：审批框显示工具名、摘要、原因；`y`/Enter 允许一次，`a` 本次会话总是允许（写入引擎会话规则），`n`/Esc 拒绝并可填写原因（回传模型）
- headless（`-p`）：非交互 Approver 一律拒绝并说明“可加 --allowedTools 或 --permission-mode”

## 5.7 上下文管理（`agent/context.ts`、`agent/compaction.ts`）

### 5.7.1 系统提示拼装

```
 角色与目标      你是墨工（Mogong）……终端里的 AI 编码 Agent
 环境            cwd、平台、日期、模型、provider、shell
 行为准则        简洁直接；引用代码用 path:line；不臆造；改代码前先读；
                 多步任务用 TodoWrite；优先 Edit 而非 Write；不要主动 git commit；
                 验证改动（测试/构建）；用户拒绝工具时要调整方案
 工具约定        何时用哪个工具、输出为空的处理
 权限说明        工具可能被拒绝；不要绕过权限系统
 记忆文件        ← loadMemoryFiles()：全局 → 各级祖先目录 → cwd → 项目 MEMORY.md
 技能索引        ← loadSkillsIndex()：插件 skills → ~/.mogong/skills → .mogong/skills
```

**记忆文件加载**（`loadMemoryFiles(cwd)`）：

1. 全局：`~/.mogong/MOGONG.md`（若不存在则找 `AGENTS.md`）
2. 工作目录链：从仓库根到 cwd 每一级目录，按 `MOGONG.md` → `AGENTS.md` → `CLAUDE.md` 顺序取第一个存在的文件
3. `@path` 引用展开：代码围栏之外行内的 `@相对路径`（或 `@~/...`）若指向存在的文件则递归内联（相对该文件所在目录解析；深度上限 5；`seen` 防环）
4. 项目级跨会话记忆：`~/.mogong/projects/<key>/MEMORY.md`（由 `/remember` 写入，跨会话保留）
5. Skills：`.mogong/skills/<name>/SKILL.md`（及用户 / 插件目录）的索引（name + description + 路径）放进系统提示，正文由模型按需 `Read`
6. 总长度上限保护（默认 60k 字符），超限截断并注明

### 5.7.2 Token 估算（CJK 感知）

```ts
estimateTextTokens(text): 逐码点累加 ——
  CJK 字符（汉字、假名、谚文、全角符号）≈ 1.0 token/字；
  其他字符 ≈ 0.27 token/字符（≈3.7 字符/token）；向上取整
estimateMessageTokens(msg): 4 + Σ 块估算（text/thinking 按文本；
  tool_use = 名称 + JSON.stringify(input)；tool_result 按 content）
estimateConversationTokens(system, messages, tools):
  system + Σ 消息 + tools JSON 估算 + 16
```

provider 回报的 usage 优先；估算只用于压缩判定与缺失兜底。上下文占用 % = `estimateConversationTokens / contextWindow`（`contextWindow` 取 `profile.contextWindow ?? settings.contextWindow ?? 128000`）。

### 5.7.3 两级压缩

每次调用模型前检查（`autoCompact !== false` 时）：

1. **micro-compact**（免费、无损语义）：只保留最近 4 条消息；更早消息中的 `tool_result` 若超过 1500 字符，替换为 `[工具结果已清理以节省上下文，原大小 N 字符]`。清理后重新估算，降到阈值以下就不再走第 2 步
2. **full compact**（LLM 摘要）：估算仍 > 80% 窗口时：
   - 选保留尾巴：从最新消息往前累加，不超过 `min(窗口 15%, 20000 tokens)`，以消息为边界（压缩后历史 = `[compactedSummaryMessage(summary), ...tail]`）
   - 摘要请求：同一 provider，无工具，system 为“摘要系统提示”，user 为 `transcriptText(其余历史)` + 可选用户指示（`/compact <指示>`）
   - 用摘要替换内存历史；**追加** `compact{summary, kept, dropped}` 日志条目；发 `compact` 事件（摘要请求的用量计入累计与会话 `usage` 条目）
   - 摘要失败：发 `notice(warn)`，本轮不压缩继续执行
3. 手动 `/compact [instructions]` 走同一条 full compact 路径；消息数过少（≤2）时提示“无可压缩内容”

压缩后的历史**以 user 消息开头**（摘要消息），保持协议兼容。

## 5.8 扩展机制

### 5.8.1 Hooks（`src/hooks/runner.ts`）

```jsonc
"hooks": {
  "PreToolUse": [
    { "matcher": "Bash|Edit",              // 工具名正则（整串匹配）；省略/空 = 全部
      "hooks": [ { "type": "command", "command": "./scripts/check.sh", "timeout": 60 } ] }
  ],
  "PostToolUse":      [ /* 同上，载荷含 tool_response */ ],
  "UserPromptSubmit": [ { "hooks": [ /* 载荷含 prompt */ ] } ],
  "SessionStart":     [ { "hooks": [] } ],
  "Stop":             [ { "hooks": [] } ]
}
```

- 执行：`sh -c <command>`，`cwd` 为项目目录，环境为 `process.env + settings.env`
- **输入**：stdin 写入 JSON 载荷 `{hook_event_name, session_id, cwd, tool_name?, tool_input?, tool_response?, prompt?}`，写完即关闭
- **输出与退出码**：

| 退出码 / 输出                      | 语义                                                                                                                                          |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`                                | 成功；stdout 若为 JSON：`decision: "block"` → 阻断并取 `reason`；`additionalContext`（或 `hookSpecificOutput.additionalContext`）追加为上下文 |
| `2`                                | 阻断：stderr 文本作为原因（PreToolUse → 该工具不执行并回错误结果；UserPromptSubmit → 取消本次提交）                                           |
| 其他 / 超时（默认 60s） / 启动失败 | 非阻断：记 `notice(warn)`，继续执行                                                                                                           |

- matcher 匹配失败按精确相等处理；非工具事件忽略 matcher

### 5.8.2 MCP（`src/mcp/`）

- 配置：`settings.mcpServers` 与项目根 `.mcp.json`（`{ "mcpServers": { ... } }`）合并：

```jsonc
"mcpServers": {
  "filesystem": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "."],
                  "env": {}, "cwd": ".", "timeoutMs": 60000, "disabled": false }
}
```

- 配置新增字段：`type: "http" | "sse"` 与 `oauth: true | { clientId?, clientSecret?, scopes?, redirectPort?, authorizationUrl?, tokenUrl?, registrationUrl? }`
- 传输：**stdio**（`type: "stdio"` 或省略，需 `command`），行分隔 JSON-RPC 2.0（`JSON.stringify(msg) + "\n"`）
- 传输：**Streamable HTTP**（`type: "http"` + `url`，可选 `headers`）——每条 JSON-RPC 消息一次 POST（`Accept: application/json, text/event-stream`），响应可为单个 JSON 或 SSE 流；保存并回传 `Mcp-Session-Id`，`close()` 时发送 `DELETE` 终止会话
- 传输：**legacy HTTP+SSE**（`type: "sse"` + `url`，`src/mcp/sse-client.ts`）——GET 建立事件流并等待 `event: endpoint` 给出的消息地址（支持相对 URL），之后通过 POST 发送 JSON-RPC，响应从 SSE `message` 事件按 id 匹配返回
- 握手：`initialize`（`protocolVersion: "2025-06-18"`、`clientInfo: {name:"mogong", version}`）→ 通知 `notifications/initialized`
- 能力：`tools/list`（游标分页，上限 50 页）、`tools/call`（拼接 `content[]` 文本；图片记 `[image: mime]`；仅 `structuredContent` 时序列化之）；`resources/list` + `resources/read`、`prompts/list` + `prompts/get`（method not found 时静默视为空）；`ping` 应答 `{}`；`roots/list` 返回空；未知服务端请求回 `-32601`
- OAuth（`src/mcp/oauth.ts`）：`oauth` 启用后按 RFC 9728 探测 `/.well-known/oauth-protected-resource` 得到授权服务器，再读 RFC 8414 `/.well-known/oauth-authorization-server`；没有 `clientId` 时走动态客户端注册（RFC 7591）；授权码 + PKCE（S256）+ 本地 `127.0.0.1` 回调（自动打开浏览器，无浏览器时可手动复制 URL）；令牌（含 refresh_token 与动态注册 client_id）写到 `~/.mogong/mcp-auth/<sha256(url) 前 24 位>.json`（0600）；过期前 30s 或收到 401 时自动 refresh 并重试一次
- 子进程退出：挂起请求 reject 并记录 stderr 尾部；单 server 启动失败只产生 warning，不阻塞会话
- 工具桥接：命名 `mcp__<server>__<tool>`（非 `[A-Za-z0-9_-]` 替换为 `_`）；描述前缀 `[MCP <server>]`；`inputSchema` 原样透传；权限上非只读（除非 `readOnlyHint`）
- 资源桥接：server 有 resources 时注册只读工具 `mcp__<server>__read_resource`（`{ uri }`，描述中列出可用 URI，校验 URI 必须在列表内）
- 提示词桥接：server 有 prompts 时生成 slash 命令（source `mcp`，经 `registerDynamicCommands` 注册；重名时加 server 前缀）；参数解析支持 `key=value`，单参数可直接位置传参；执行 `prompts/get` 后把渲染文本作为 prompt 交给 Agent
- 生命周期：启动时并行连接全部启用的 server，会话结束 `close()`；`mogong mcp` 列出状态、工具、资源与提示词
- 路线图：MCP sampling / elicitation、真实第三方 OAuth 服务联调

```jsonc
// SSE + OAuth 示例
"mcpServers": {
  "remote": { "type": "sse", "url": "https://example.com/sse", "oauth": true }
}
```

### 5.8.3 Slash 命令（`src/commands/registry.ts`）

| 命令                      | 说明                                                              |
| ------------------------- | ----------------------------------------------------------------- |
| `/help`                   | 列出内建与自定义命令                                              |
| `/clear`                  | 清空当前对话，新建会话                                            |
| `/compact [指示]`         | 立即压缩上下文（可带摘要侧重）                                    |
| `/model [provider/model]` | 查看或切换模型；`/model deepseek/deepseek-v4-pro` 可跨 provider   |
| `/sessions`               | 列出当前目录的历史会话（id、时间、首条消息摘要）                  |
| `/resume [id]`            | 恢复指定会话（`latest` 或 id 前缀）并清屏                         |
| `/permissions`            | 显示当前模式与生效规则（含来源）                                  |
| `/cost`                   | 累计 token 用量与估算费用、上下文占用                             |
| `/copy [n]`               | 复制倒数第 n 条助手回复（默认 1）到剪贴板                         |
| `/remember <内容>`        | 把一条信息写入当前项目的跨会话记忆（`MEMORY.md`）                 |
| `/rewind [n]`             | 回退会话到之前第 n 条用户消息之前（默认 1），并落盘 `rewind` 条目 |
| `/init`                   | 以预设提示让 agent 分析仓库并生成 `MOGONG.md`                     |
| `/exit`                   | 退出                                                              |

**自定义命令**：`.mogong/commands/<name>.md`（项目）与 `~/.mogong/commands/<name>.md`（用户；同名项目优先）。文件可选 frontmatter（`description`、`argument-hint`），正文为提示词模板，`$ARGUMENTS` 替换为调用参数，例如：

```markdown
---

## description: 审查当前 git 暂存区的改动

请审查暂存区的改动（git diff --cached），重点关注正确性、边界条件和安全问题，
每条问题给出 file:line 与修改建议。
补充要求：$ARGUMENTS
```

输入解析：以 `/` 开头且第一段匹配已注册命令（内建、MCP prompt 或自定义）才按命令处理，否则当普通提示（避免误伤 `/etc/hosts` 这类路径）。

**MCP prompts**：MCP manager 生成的命令来源标为 `mcp`（优先级低于内建命令、高于自定义命令），`/help` 中标注 `（MCP）`。

### 5.8.4 Skills

`.mogong/skills/<name>/SKILL.md`（项目）、`~/.mogong/skills/<name>/SKILL.md`（用户）以及插件提供的 skills 目录；frontmatter 支持 `name` / `description`，同名时项目 > 用户 > 插件。`loadSkillsIndex(cwd)` 只把索引（名称、描述、路径）放进系统提示，模型在任务匹配时用 `Read` 读取正文（渐进披露）。

### 5.8.5 插件（`src/plugins/registry.ts`）

插件是一个目录 + `plugin.json` 清单，放在 `.mogong/plugins/<dir>/plugin.json`（项目）或 `~/.mogong/plugins/<dir>/plugin.json`（用户；同名插件项目优先）。清单字段：

```jsonc
{
  "name": "my-plugin", // 缺省用目录名
  "version": "0.1.0",
  "description": "...",
  "enabled": true, // false 时忽略
  "commands": "commands", // 自定义命令目录（相对插件目录，默认 commands）
  "skills": "skills", // Skills 目录（默认 skills）
  "hooks": {
    "PostToolUse": [
      /* 与 settings.hooks 同格式 */
    ]
  },
  "mcpServers": { "svc": { "command": "node", "args": ["srv.js"] } }
}
```

- 插件的 `commands/`、`skills/` 自动进入自定义命令与 Skills 索引（来源标为 `plugin`，优先级低于项目与用户命令）
- `applyPluginSettings(settings, cwd)` 把插件的 `hooks` / `mcpServers` 合并进生效配置（用户的 settings 在后、优先；`mcpServers` 同名时用户覆盖插件）
- 插件只做清单 + 目录约定，不执行任意代码、不引入独立运行时

**插件管理（`src/plugins/install.ts`）**：

- `mogong plugin list`：列出 `~/.mogong/plugins` 下所有插件（含 `enabled: false` 的停用项）
- `mogong plugin search <关键词>`：读取插件索引（`settings.pluginRegistry` 或 `MOGONG_PLUGIN_REGISTRY`，本地文件路径 / `file://` / http(s) URL）并按名称与描述过滤；索引格式 `{ "plugins": [{ "name", "version?", "description?", "url?" | "path?" }] }`
- `mogong plugin add <spec>`：`spec` 可为本地目录（`fs.cpSync` 复制，跳过 `.git`）、git URL（`git clone --depth 1` 到临时目录后复制）或索引中的插件名；目标目录为 `~/.mogong/plugins/<plugin.json name>`，已存在时拒绝覆盖
- `mogong plugin remove <名称>`：按目录名或清单 name 匹配，只允许删除 `~/.mogong/plugins/` 下的目录
- 没有托管的市场服务：索引只是一个 JSON 文件，由团队 / 社区自行托管

### 5.8.6 ACP 服务端（`src/acp/server.ts`）

`mogong acp` 以 stdio 上的 NDJSON JSON-RPC 2.0 作为 Agent Client Protocol 服务端（面向编辑器 / IDE）：

- 请求：`initialize`（返回 `protocolVersion: 1`、`agentCapabilities: { loadSession: true, promptCapabilities: { image: false, audio: false, embeddedContext: false } }`、`agentInfo`）、`session/new`（按 cwd 加载 settings / plugins / MCP，解析模型并创建 `AgentRuntime`，返回 `sessionId`；支持 ACP `mcpServers` 合并）、`session/load`（按 `sessionId` 在 `<cwd>` 的项目会话目录里精确匹配并恢复磁盘会话，随后回放历史：用户消息发 `user_message_chunk`、助手文本发 `agent_message_chunk`，返回 `{}`；只做 id 精确匹配，不接受文件路径，未知 id 报 -32602）、`session/prompt`（提取 text / resource_link / resource 块，运行 `runtime.send`，返回 `{ stopReason }`，取值 `end_turn | max_tokens | max_turn_requests | refusal | cancelled`）、`session/cancel`（通知，调用 `runtime.abort()`）
- 通知：`session/update` —— `agent_message_chunk` / `agent_thought_chunk`（text/thinking delta 与 notice）、`tool_call`（`toolCallId = tool_use id`，kind 映射：Bash→execute、Write/Edit→edit、Read/WebFetch→read、Glob/Grep/WebSearch→search）、`tool_call_update`（completed / failed，附内容预览与 `rawOutput`）、`plan`（来自 TodoWrite）
- 审批：`AgentRuntime.approver` 向客户端发 `session/request_permission`（选项 `allow_once` / `allow_always` / `reject_once`），把客户端 `outcome.selected.optionId` 映射为批准 / 总是允许 / 拒绝；`outcome.cancelled` 视为拒绝
- 客户端终端代理（`src/acp/terminal.ts`）：`initialize` 声明 `clientCapabilities.terminal: true` 时，每个会话的 Bash 工具会被替换为 `createClientTerminalBashTool` —— 名字与输入 schema 不变（`command`、`timeout`、`description`），但命令走客户端的 `terminal/create` 执行（按平台包装：POSIX 为 `/bin/bash -c <命令>`，Windows 为 `cmd /d /s /c <命令>`；参数 `{ sessionId, command, args, cwd, env: [{ name, value }]（含 MOGONG_SESSION_ID）, outputByteLimit }`），随后 `terminal/wait_for_exit` 与 `terminal/output`，结束时 `terminal/release`。超时（`timeout`，默认 120s）或中断会先发 `terminal/kill`，并给客户端 1.5s 宽限期报告退出状态。输出上限 30000 字符（中间省略），工具结果文本与本地 Bash 一致（`Exit code: N` + `output:`）；不支持 `run_in_background`。未声明 `terminal` 能力时使用本地 Bash 工具，不发任何 `terminal/*` 请求
- 并发与收尾：输入按行非阻塞派发（prompt 运行中仍可处理 `session/cancel` 与客户端响应）；stdin 结束后等待在途请求写回响应再关闭会话与 MCP 连接
- 客户端 fs 代理（`src/acp/fs.ts`）：`initialize` 声明 `clientCapabilities.fs` 时，每个会话的 Read / Write 工具会换成客户端版（`createClientFsReadTool` / `createClientFsWriteTool`）—— 名字与输入 schema 不变，`file_path` 先相对会话 cwd 解析为绝对路径。Read 发 `fs/read_text_file { sessionId, path, line?, limit }`（`limit` 默认 1500，`line` 即 1 基的 `offset`），返回内容按 `line` 起编号，沿用本地 `行号\t内容` 的 6 列补白与单行 2000 字符截断；由于客户端不返回文件总行数，读满 `limit` 行时会追加一行「可用 offset/limit 继续读取」的提示。Write 发 `fs/write_text_file { sessionId, path, content }`。两种能力都声明时 Edit 也会被代理（`createClientFsEditTool`）：ACP 没有编辑方法，因此先用 `fs/read_text_file`（不带 `line`/`limit`）取回完整原文，在本地做与本地 Edit 相同的空串 / 相同 / 唯一性 / `replace_all` 校验并生成 diff 摘要，再用 `fs/write_text_file` 整文件写回。能力逐项开关（`readTextFile` / `writeTextFile`，Edit 需要两者），客户端调用失败会变成错误工具结果。这样写入只落在客户端文件系统上；若路径在本地也存在，则读写会登记进会话的 `FileStateTracker`，Edit 对这类文件仍保留本地的「先读后改、读后未被外部修改」校验。Glob、Grep 仍在本地执行（ACP 没有搜索方法）

## 5.9 会话存储（`src/session/store.ts`）

### 5.9.1 目录布局

```
~/.mogong/
├── settings.json               # 全局配置
├── MOGONG.md                   # 全局记忆
├── commands/                   # 全局自定义命令
└── projects/
    └── <basename>-<sha1(realpath(cwd)).slice(0,8)>/
        └── <sessionId>.jsonl   # 一次会话一个文件（sessionId = 时间戳+随机；ACP 用 sess_<12 位十六进制>）
```

`SessionStore.create(cwd, provider, model, id?)` 可指定会话 id（只接受 `[A-Za-z0-9_-]`，否则回退随机 id）——ACP 的 `session/new` 用它让磁盘会话 id 与对客户端暴露的 `sessionId` 一致，从而 `session/load` 能按 id 找回来。

### 5.9.2 JSONL 条目

```ts
type SessionEntry =
  | { type: 'meta'; sessionId: string; cwd: string; provider: string; model: string; createdAt: string }
  | { type: 'message'; role: Role; content: ContentBlock[]; usage?: Usage; timestamp: string }
  | { type: 'compact'; summary: string; kept: Message[]; dropped: number; timestamp: string }
  | { type: 'rewind'; kept: Message[]; timestamp: string } // /rewind 回退后的历史
  | { type: 'usage'; usage: Usage; timestamp: string }; // 子代理等未落消息的用量
```

- 全程同步追加（`appendFileSync`），每行一个合法 JSON，崩溃最多损坏最后一行（读取时跳过坏行）
- 创建会话时先写 `meta`，随后每条消息即时落盘（用户消息、assistant 消息、tool_result 消息、compact、rewind、usage）

### 5.9.3 重放与恢复

- `loadState(file)`：从头扫描；`message` 追加到 `messages`；遇 `compact` 重置为 `[compactedSummaryMessage(summary), ...kept]`；遇 `rewind` 重置为 `kept`（`/rewind` 回退）；用量 = 所有 `message.usage` 与 `usage` 条目之和
- `listSessions(cwd)`：扫描项目目录所有 `.jsonl`，读取 `meta` + 首条 user 文本做预览，按 mtime 倒序
- `latestSession(cwd)`：取 mtime 最新者
- 恢复只重建对话历史；运行态（todo、fileState）不持久化
- CLI：`-c/--continue`、`-r/--resume [id]`；TUI 内 `/resume <id>`；print 模式同样写会话日志并在 JSON 输出中包含 `session_id`

## 5.10 界面层（`src/ui/`）

### 5.10.1 Ink TUI（`app.tsx` 编排层 + `hooks/` + `components/`）

布局与展示规范见 3.3。实现要点：

- 源码结构（按模块划分）：`app.tsx` 只做事件循环与状态编排，视图状态拆入 hooks（`useTranscriptViewport` 滚动/可见范围/锚定、`useTextSelection` 选区状态机/鼠标 + `useCopyOnSelect` 自动复制、`useExpansionState` 折叠/明细、`useKeybindings`），组件按目录拆分：`components/messages/` 逐条消息 + `Messages` 列表，`components/MarkdownView.tsx`，`components/Spinner/`，`components/shell/`（运行中 Bash 预览），`components/PromptInput/`（InputBox/PromptInput、`PromptInputFooter`、`HistorySearchInput`、`PromptInputFooterSuggestions`、`inputBuffer`/`inputPaste` 粘贴占位符及 `usePromptInputBuffer`/`useInputHistory`/`useHistorySearch`/`usePromptSuggestions`/`usePromptPaste`/`usePromptInputPlaceholder` 状态 hooks），`components/transcript/`（视口、选区高亮、行高估算 `rows.ts`），`ink/components/ScrollBox.tsx`，`design-system/KeyboardShortcutHint.tsx`；`components.tsx` 保留为兼容 barrel；工具按 `tools/<Name>Tool/index.ts` 目录化，后台任务在 `tasks/background.ts`，工具结果渲染在 `toolResults/`（`BashToolResultMessage` 等）
- 选区状态机（`ui/ink/selection.ts` + `hooks/useTextSelection.ts` + `hooks/useCopyOnSelect.ts`）：使用 `SelectionState` 与 `createSelectionState` / `startSelection` / `updateSelection` / `finishSelection` / `clearSelection` / `hasSelection` / `selectionBounds` / `isCellSelected` / `getSelectedText`；按下后 `focus` 为空，首次移动仍在 anchor 同格会被忽略（单击不会变成 1 格选区），拖选结束由 `useCopyOnSelect` 订阅选区通知自动复制并保留高亮（`copySelectionNoClear`），`copySelection` 复制后清除高亮
- 滚动视口（`ui/ink/components/ScrollBox.tsx` + `ui/ink/scrollBox.ts` + `hooks/useTranscriptViewport.ts`）：`ScrollBox` 负责固定高度裁剪、`contentOffset`（负 `marginTop`）平移与覆盖层；`virtualItemRange` 在可见窗口上下各扩展 `OVERSCAN_ROWS=80` 行作为虚拟渲染窗口（overscan），只渲染窗口内条目同时保持视口内容逐行对齐

- 转录视口：已完成条目渲染在应用内可滚动视口中（固定高度 + `overflow="hidden"`，内层用负 `marginTop` 表示滚动偏移），只渲染与可见行区间相交的条目，不再使用 Ink `<Static>` 写入终端滚动历史；其下方动态区保留“流式中的助手消息 / 运行中工具 / spinner”、输入区与状态栏（行数计算与视口共用 `itemRows` / `liveRows` / `statusRows`）
- 滚动（`ui/ink/scrollBox.ts` + `hooks/useTranscriptViewport.ts`，视口渲染 `components/transcript/TranscriptViewport.tsx`）：贴底时自动跟随（sticky）；`PageUp`/`PageDown`（翻一页少一行）、鼠标滚轮（SGR 上报 DECSET 1002 + 1006，每格 3 行）、`Ctrl+Home` 到顶部、`Ctrl+End` 回到底部；上滚时在视口正下方显示提示行 `回到底部 · Ctrl+End` / `Jump to bottom · Ctrl+End`，期间有新的用户/助手消息到达则显示 `N 条新消息 · …`（在 `pushItem` 计数），左键点击该行同样回到底部；发送消息会回到最新输出并恢复跟随；`/clear` 重置滚动状态
- 文本选择与复制（`ui/ink/selection.ts` + `hooks/useTextSelection.ts` + `components/transcript/SelectionHighlight.tsx` + `utils/clipboard.ts`）：在转录区按住左键拖动即创建选区（按显示列计算，兼容 CJK 宽字符），通过视口内绝对定位（`marginTop`/`marginLeft`）的反显覆盖层高亮；松开鼠标即复制选中文本，并在状态栏闪现 2 秒 `已复制 N 字符` / `Copied N chars`；右键对当前选区再次复制；无选区时右键粘贴剪贴板文本（与 `Ctrl+V` 走同一粘贴路径，剪贴板为空时给出提示）；有选区时 `Ctrl+C` 复制选区并清除选区（不清空输入也不退出），其他按键（输入、粘贴等）也会清除选区；选区同步保存在 ref 中，快速拖动时 press/motion/release 落在同一数据块也能在松开时正确复制；单击或 `Esc` 清除选区（单击不会复制）；纯文本行由与 `ItemView` 逐行一致的 `itemPlainLines()` 提供（`itemRows` 也由它派生）。剪贴板策略：本机优先原生工具（macOS `pbcopy`、Windows `clip`、Linux `wl-copy` / `xclip` / `xsel`），tmux 内用 `tmux load-buffer -w -`（失败回退 `load-buffer`），否则 OSC 52（`ESC]52;c;<base64>ST`，tmux 内用 DCS passthrough 包裹）；SSH 会话跳过本机工具。`/copy [n]` 从运行时历史复制倒数第 n 条助手回复
- 折叠式会话显示（`buildDisplayItems` / `summaryText`）：默认（`expandAll=false`）把同一回合连续的 `tool` 条目与仅含思考的 `assistant` 条目折叠成 `summary` 条目（负数 id = `-lastWorkItemId`，保证行数/纯文本缓存键稳定），按工具类别计数：Read→读取文件、Grep→搜索模式、Glob→列目录、Edit/Write→编辑文件、Bash→shell 命令、其他→调用的工具，`status==='error'` 计入失败；思考耗时按阶段累计到 `assistant.thinkingMs`（`thinking_delta` 开始计时，`message`/`tool_start` 结束结转），活动行使用固定英文文案（不随界面语言翻译）：`Thought for <时长>, edited N file(s), searched for N pattern(s), read N file(s), listed N directory(ies), called N tool(s), ran N shell command(s)`，格式为 `  <子句以 ", " 连接>[ · N failed]`：当前回合运行中不弱化（`active`），结束后弱化，失败部分红色；工具/思考条目与同一回合内后面还有工具/思考的中间过程助手正文在折叠模式隐藏（不打断摘要），最终正文保留但去掉 thinking 部分。左键单击转录区任意位置或按 `Ctrl+O` 切换 `expandAll`，在摘要视图与完整明细视图之间切换（切换时清空行数/纯文本缓存）；明细形态下单击可展开条目单独展开/收起工具输出或思考（并锚定视口顶部），点击其他位置则回到折叠形态。折叠模式下 `LiveView` 隐藏流式思考文本（`showThinking={expandAll}`），运行中的工具实时显示在摘要下方；运行状态行动画帧（macOS `· ✢ ✳ ✶ ✻ ✽`，Linux `· ✢ * ✶ ✻ ✽`），英文动词使用完整动词表（187 个，含 Infusing / Julienning）
- 回合完成行（`completion` 条目 / `completionText` / `completionVerbFor` / `formatDoneTime`）：`runAgentTurn` 在 `done` 事件记录 `turnDoneReasonRef`，`finally` 里若 reason 为 `completed` 或 `max_turns` 且 `turnStartRef` 有效，则以 `runtime.sessionId:turnSeq` 为种子用 FNV-1a 32 位哈希从 `TURN_COMPLETION_VERBS`（Baked / Brewed / Churned / Cogitated / Cooked / Crunched / Sautéed / Worked）稳定选词，推入 `completion` 条目（`durationMs = endedAt - startedAt`，`doneAt = endedAt`）；渲染为弱化行 `✻ <Verb> for <duration> · done <H:MM>`（`formatElapsedSeconds` + 本地 24 小时 `H:MM`），作为非工作条目保留在折叠视图与明细视图中，位于最终正文之后
- 后台命令（`tasks/background.ts` 的 `BackgroundTaskManager` + `tools/BashTool/index.ts`）：Bash 输入新增 `run_in_background`（立即返回 `Command running in the background with ID: bash_N`，`ToolResult.display = "Running in the background"` 仅供 TUI 预览，模型仍看到完整 content）；后台任务通过 `BackgroundTaskManager.register()` 登记，进程 close 时 `handle.finish(exitCode, output)` 更新为 `completed`/`failed` 并通知订阅者。前台 Bash 会把自己的 `ForegroundBash` 登记为当前前台任务，运行中 `Ctrl+B` 调 `runtime.moveForegroundBashToBackground()` → `detachForeground()` → 把同一子进程转为后台任务并立即 resolve 工具结果（模型继续下一轮）；LiveView 在运行中的 Bash 下方显示 `     (ctrl+b to run in background)`。TUI 订阅 `runtime.backgroundTasks`：任务结束（非 running）时推入 `background` 条目（`backgroundText()` 生成 `Background command "<描述>" completed (exit code 0)` / `failed with exit code N`，作为非工作条目打断活动行分组）；若当前空闲则自动开启下一轮（`runAgentTurn(..., { hiddenUser: true })`，不显示 ❯ 用户消息），把 `[Background command ...]` + 命令 + 输出尾部作为隐藏用户消息交给模型；若正在运行则进入 `pendingBackgroundRef` 队列，当前回合结束后再自动继续。
- Markdown 渲染（`utils/markdown.ts` + `components/MarkdownView.tsx`）：自实现轻量 Markdown 解析与布局，输出逐行带样式的 `MdSpan`（`MdStyle`：bold/italic/underline/dim/color）；`hasMarkdownSyntax()` 判断是否含语法，无语法时助手正文仍走原 `<Text>` + `wrapToLines` 快速路径（保持既有测试与换行行为）。支持块：围栏代码块（` ``` `/`~~~`，灰色、硬换行）、标题（`#`–`######` 去掉 `#`，h1 粗斜体下划线、其余粗体）、分隔线、表格（按列宽对齐的 `| a | b |` 与 `|---|` 分隔行）、引用（`│ ` 弱化竖线 + 斜体，续行保持竖线）、无序/有序/任务列表（`- `、`1. `、`☐`/`☑`，按缩进嵌套，续行悬挂缩进；前缀 cell 不参与断行）、段落（逐行保留换行）；行内支持粗体、斜体（下划线标识符不误判）、行内代码（黄色）、`[文本](url)`（青色下划线，只显示文本）、图片、反斜杠转义，不支持删除线。`wrapMdSpans()` 按终端显示宽度（`string-width`，CJK 双宽）换行并保留样式；`layoutMarkdown()` 在块之间插入空行并去掉首尾空行；`MarkdownView` 把每行渲染为 `<Text wrap="truncate-end">` 内的嵌套样式 `<Text>`；`itemPlainLines()` 用 `markdownPlainLines()` 取同一布局的纯文本，供选区高亮/复制并保证与渲染逐行一致；`LiveView`/`liveRows` 对流式助手文本同样走 Markdown 布局；`ItemView` 在 `hasMarkdownSyntax` 为真时使用 `MarkdownView`
- 折叠详情与点击展开（`toolOutputParts` / `toolDisplayLines` / `thinkingLine` / `clickTogglesExpansion`）：工具条目保存完整输出 `output`（Bash 结果先经 `cleanToolOutput()` 去掉内部格式：成功时隐藏 `Exit code: 0` 与 `stdout:`/`stderr:` 标签，失败时保留 `Exit code: N`，超时/中断提示保留，空输出为 `(无输出)`），默认只显示 `resultPreview()` 的紧凑预览（最多 3 行、每行 ≤120 字符、超出时末行 `…（共 N 行）`），被截断时追加弱化提示 `(ctrl+o 展开)` / `(ctrl+o to expand)`；助手思考折叠为按终端显示宽度截断的**单行**（`truncateToWidth`，总宽度不超过终端列数），超出时同样追加提示。展开状态由 `expandAll`（`Ctrl+O` 全局切换折叠/明细视图，同时清空单条覆盖与 `transcriptShowAll`）、`transcriptShowAll`（明细视图内 `Ctrl+E` 切换全部展开 ↔ 折叠预览，同时清空单条覆盖）与 `expandOverrides`（按 item id 覆盖）共同决定，实际是否展开为 `override ?? (expandAll ? transcriptShowAll : false)`；明细视图下 `Esc` 或输入为空时的 `q`（Transcript 上下文 `transcript:exit`）经 `InputBox.onExitTranscript` 回到折叠视图；单击（press/release 同一单元格、未拖动）工具条目的内容行或截断的思考行会切换该条的展开状态（`clickTogglesExpansion` 按 `itemPlainLines` 行号做命中判断，思考行覆盖展开后换行的全部行），交互提示为 “Click to expand collapsed tool results” / `ctrl+o to expand`；真实鼠标单击的 ±1 列抖动（同一行内至多 1 列的微小拖动）在可展开条目上同样按单击处理。点击单个条目展开时若当前正在贴底跟随，会固定视口顶部并退出跟随（显示 `回到底部` 提示），避免内容变高后把展开的部分滚出视口、看起来像点击没反应。展开后工具显示完整输出行、思考显示完整文本；`ItemView` / `itemPlainLines` / `itemRows` 都接受 `expanded` 与 `columns` 参数并保持一致，展开状态变化时清除对应行数/纯文本缓存，`/clear` 重置全部展开状态。工具结果前缀：首行 `  ⎿  `（`⎿` 后两个空格）、续行缩进 5 列
- 键位系统（`ui/keybindings/`：`types`/`parser`/`resolver`/`validate`/`schema`/`defaultBindings`/`loadUserBindings`/`shortcutFormat`/`useShortcutDisplay` + `components/PromptInput/historySearch.ts`）：沿用 `keybindings.json` 结构与动作名，上下文 `Global / Chat / Scroll / Task / Transcript / HistorySearch / Confirmation`，默认绑定（Global：ctrl+c/c、ctrl+d、ctrl+l、ctrl+t、ctrl+o、ctrl+r、ctrl+shift+c；Chat：escape、shift+tab、meta+p、enter、up/down；Scroll：pageup/pagedown/ctrl+home/ctrl+end；Task：ctrl+b；Transcript：ctrl+e、escape、q；HistorySearch：ctrl+r、escape/tab、ctrl+c、enter）；`parseKeystroke`/`parseChord` 支持修饰键别名（ctrl/control、alt/opt/option、shift、meta、cmd/command/super/win、esc/return/space/方向键）与空格分隔的多键和弦；用户配置 `~/.mogong/keybindings.json`（数组块 `{context, bindings}`，值为动作或 `null` 解绑）追加在默认配置后、同和弦后出现者生效；`ctrl+c`/`ctrl+d` 为保留键不可重绑；未知上下文/动作、非法和弦、非法 JSON 会忽略并产生 `warnings`；`KeybindingResolver` 支持和弦前缀（`chord_started`）与取消、`shortcut(action, context, fallback)` 取用户覆盖后的显示文本。落地动作：Shift+Tab `chat:cycleMode` 调 `runtime.cyclePermissionMode()`（`permissions/engine.ts` 的 `nextPermissionMode`：`default → acceptEdits → plan → default`，跳过 bypassPermissions）并刷新状态栏 + 提示；Alt+P `chat:modelPicker` 打开模型选择器；Ctrl+R `history:search` 在 InputBox 打开增量历史搜索（`historyMatches` 不区分大小写、最新在前；`(反向搜索)\`query\': match` 标题行，`historySearch:next/accept/cancel/execute`分别对应循环/接受/恢复原输入/执行）；Ctrl+T`app:toggleTodos`在`buildDisplayItems`前过滤`todos`条目；Ctrl+L`app:redraw`写`ESC[2J ESC[3J ESC[H`并在`StatusBar`注入随`redrawNonce`奇偶变化的零宽`ESC[0m`强制 Ink 重画整帧；Ctrl+Shift+C`selection:copy`仅复制选区；Ctrl+B`task:background`；`runInBackgroundHint()` 在 tmux（`TMUX`环境变量）内显示`ctrl+b ctrl+b (twice)`。InputBox 的 `useInput`在`active || busy` 时激活（忙碌时仅响应 Esc/Ctrl+C 中断，修复运行中 Esc/Ctrl+C 无法中断的问题），历史搜索状态与选区状态（`selectionActive`）参与 Esc 的优先级判定（有选区先清除选区，不退出明细）；界面提示动态读取用户键位：`expandHint()`按`app:toggleTranscript`显示`(ctrl+o 展开)` 的自定义键，`runInBackgroundHint()`/`components/design-system/KeyboardShortcutHint.tsx`按`task:background` 显示转后台提示
- 运行中实时状态行（`RunningStatus`，`components/Spinner/SpinnerAnimationRow.tsx` + `SpinnerGlyph.tsx` + `verbs.ts`）：忙碌时在输入框上方显示单行：动画 spinner + 旋转动词（中：思考中 / 酝酿中 / …；英：Thinking / Pondering / Metamorphosing / …，按已用时每 3 秒切换）+ `(Ns · ↓ N tokens · thought for Ns)`：本回合已用时、输出 token = 本回合已完成消息的 `usage.outputTokens` 累计 + 当前流式增量的 `estimateTextTokens()` 估算、思考用时 = 首个 `thinking_delta` 到思考结束的时长（≥1 秒才显示）。状态栏保留 `esc 中断` / `esc to interrupt` 提示；`RUNNING_STATUS_ROWS` 计入布局行数
- Bash 工具展示：`tool_start` 从 Bash 输入提取 `description` / `command` 并记录 `startedAt`（按 tool_use id 记录，兼容并行调用）；有 `description` 时工具标题为 `● <description>`（完成态带耗时 / 已拒绝后缀），否则沿用 `● Bash(command)` / `名称(摘要)`；运行中标题追加已用时 `· 4m 19s`（≥1 秒，`formatElapsedSeconds` 分钟与秒之间带空格），带 description 的 Bash 在标题下显示多行命令预览（`liveBashCommandLines`：首行 `  ⎿  $ cmd`，续行缩进 5 列，最多 5 行，超行或超宽时按列宽截断并在末行追加 `… (用时)`）；完成态输出经 `cleanToolOutput()` 清理后显示结果预览。`itemPlainLines()` / `liveRows()` 同步镜像该展示供选区/复制与布局使用
- Tip 提示行（`TipLine`）：输入框上方（运行状态行下方）显示一行弱化的轮换提示（`提示：...` / `Tip: ...`，共 5 条，每 15 秒切换；审批框或模型选择器显示时隐藏，`TIP_ROWS` 计入布局行数）
- 事件 → 界面映射：

| AgentEvent                      | UI 行为                                                                                                                            |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `text_delta` / `thinking_delta` | 追加到动态区流式缓冲；驱动实时状态的 token 估算 / 思考计时                                                                         |
| `message`                       | 完整 assistant 消息推入转录区，清空流式缓冲；刷新用量；把 `usage.outputTokens` 计入本回合累计                                      |
| `tool_start`                    | 动态区显示运行中工具块（带 description 的 Bash 为 `● description` + `  ⎿ $ command`，否则 `● Tool(summary)`），按 tool_use id 记录 |
| `tool_end`                      | 工具条目推入转录区（同标题形式 + 耗时 + 结果预览）；刷新状态栏                                                                     |
| `todos`                         | 待办列表条目推入转录区                                                                                                             |
| `compact`                       | 系统通知条目                                                                                                                       |
| `notice`                        | 系统通知条目（info / warn / error）                                                                                                |
| `done`                          | 结束运行态，输入框恢复                                                                                                             |

- 流式节流：`text_delta` / `thinking_delta` 先累积到缓冲，约 40ms 合并刷新一次（`message` 事件到达时取完整消息并丢弃未刷新缓冲），避免逐 token 重绘
- 审批：`Approver` 回调通过 React 状态弹出审批框并返回 Promise；审批框激活时主输入框 `isActive: false`
- 输入：受控 atom 缓冲（`ui/input-buffer.ts`：普通 `char` atom + 折叠粘贴的 `paste` atom）与光标；方向键、Backspace/Delete（粘贴占位符整体删除）、上下历史、Enter 提交并把粘贴占位符展开为完整文本；`Tab` 补全 slash 命令（唯一匹配补全、多匹配补公共前缀）；`Ctrl+V` 读取系统剪贴板文本（`readClipboardText`：`wl-paste` / `xclip` / `xsel` / `pbpaste` / PowerShell `Get-Clipboard`）并走同一粘贴路径插入（多行文本折叠为占位符），即 Ctrl+V 文本回退；行尾 `\` + Enter 换行（多行输入）；运行中 Esc/Ctrl+C 调 `runtime.abort()`
- 粘贴：`runTui` 开启 bracketed paste（DECSET 2004，退出时恢复），终端会把粘贴内容用 `ESC[200~ … ESC[201~` 包裹；多行或超过 1000 字符的粘贴折叠为单个占位符 atom `[粘贴文本 #1 +N 行]` / `[Pasted text #1 +N lines]`（末尾换行不计入行数），不再自动提交；短单行粘贴直接内联插入；不支持 bracketed paste 的终端回退为“含换行的数据块按多行粘贴处理”（不自动提交），但单行且以 `\r` 结尾的数据块视为“快速输入 + Enter”（插入并提交）；粘贴过程中按 Ctrl+C 取消本次粘贴

### 5.10.2 Headless 模式（`ui/print.ts`）

- `--output-format text`：`text_delta` 流式写 stdout；`tool_start`/`tool_end`/`compact`/`notice` 写 stderr；退出码 0 / 1
- `--output-format json`：stdout 仅在结束时输出 `{result, session_id, usage, cost_usd?, num_turns, is_error}`
- `--output-format stream-json`：stdout 逐行输出 `AgentEvent` 的 JSON（NDJSON 事件流，适合编辑器 / 脚本订阅），stderr 仍有工具与 notice 日志
- 无交互审批：非交互 Approver 默认拒绝
- 提示词来源：位置参数；或 `-p` 无参数时从非 TTY stdin 读取

## 5.11 CLI 与配置

### 5.11.1 命令行

```
mogong [options] [prompt]

  -p, --print                 headless 模式（打印结果后退出）
      --output-format <fmt>   text | json | stream-json（仅 print；stream-json 为 NDJSON 事件流）
  -m, --model <name>          模型（可写 provider/model）
      --provider <name>       provider（预设名或自定义 profile 名）
      --permission-mode <m>   default | acceptEdits | plan | bypassPermissions
      --allowedTools <list>   逗号分隔的 allow 规则，如 "Bash(npm test:*),Read"
      --disallowedTools <l>   逗号分隔的 deny 规则
  -c, --continue              继续当前目录最近的会话
  -r, --resume [id]           恢复指定会话（缺省为最近）
      --max-turns <n>         单次请求的最大轮数
  -v, --version               版本
  -h, --help                  帮助

子命令:
  mogong sessions             列出当前目录的历史会话
  mogong config               显示生效配置、provider/model 解析结果与配置文件路径（Key 脱敏）
  mogong mcp                  列出 MCP server 状态、工具、资源与提示词
  mogong plugin <list|search|add|remove>  插件管理（索引：pluginRegistry / MOGONG_PLUGIN_REGISTRY）
  mogong acp                  以 ACP 服务端模式运行（stdio JSON-RPC）
```

界面语言：`--help`、参数 / 配置错误、print 模式日志与 TUI 关键文案支持中英切换（`settings.language`: `zh`（默认）| `en`，或环境变量 `MOGONG_LANG`）；文案表见 `src/i18n.ts`，未覆盖的深层诊断仍为中文。

### 5.11.2 配置文件层级与合并

加载顺序（后者覆盖前者）：

1. `~/.mogong/settings.json`（用户全局）
2. `<cwd>/.mogong/settings.json`（项目，可入库）
3. `<cwd>/.mogong/settings.local.json`（项目本地，gitignore）
4. `<cwd>/.mcp.json`（只取 `mcpServers`）
5. 环境变量：`MOGONG_HOME`、`MOGONG_PROVIDER`、`MOGONG_MODEL`、`MOGONG_PERMISSION_MODE`、`MOGONG_API_KEY`、`MOGONG_LANG`、`MOGONG_PLUGIN_REGISTRY`
6. CLI 参数

合并规则：标量后者覆盖；`providers.<name>` 逐字段合并（`headers`、`extraBody` 按 key 合并）；`permissions.{allow,deny,ask}` 数组拼接；`hooks.<event>` 数组拼接；`mcpServers` 按 server 名覆盖；`env` 按 key 合并；`statusLine` 逐字段合并（`statusLine.balance` 也逐字段合并，`apiUrl` 取后者的值）。

**状态行（`statusLine`）**：TUI 底部状态行默认由 `StatusBar` 渲染；配置了 `statusLine` 后可换成内建 HUD 或外部命令。

```jsonc
"statusLine": {
  "type": "builtin",                // builtin（默认）| command
  "command": "~/.mogong/status.sh", // type=command 时执行：stdin 收状态 JSON，stdout 一行文本
  "timeout": 3,                     // 外部命令超时秒数（默认 3s，超时连同子进程一起 kill）
  "refreshInterval": 0,             // 外部命令最小重跑间隔秒数（默认 0 = 只在状态变化时重跑）
  "balance": {                      // 可选：内建 HUD 的账户余额
    "apiUrl": "https://api.deepseek.com/user/balance",
    "currency": "CNY",              // CNY（默认）| USD
    "apiKeyEnv": "DEEPSEEK_API_KEY", // 缺省用当前 provider 的 apiKeyEnv
    "cacheSeconds": 300             // 余额缓存秒数（默认 300s）
  }
}
```

- `type: "builtin"`：单行 HUD，顺序即优先级（超宽时由 `StatusBar` 在行尾截断）：`✻ mogong v<版本> · <provider>/<model> · <模式|临时提示> · esc 中断 · ctx <占比>% · 本轮 <费用> · 缓存 <命中率>% · 累计 <费用> · 余额 <金额> · <会话 id>`。模型未收录单价时不显示费用段；没有输入 token 时不显示缓存命中；未配置 `balance` 时不显示余额段。
- `type: "command"`：每次状态变化（模型 / 会话 / 模式 / 用量 / 上下文 / 忙碌标记 / 会话 id）或 `refreshInterval` 到期时异步跑一次命令：stdin 收到状态 JSON（`{version, provider, model, modelLabel, mode, notice, sessionId, busy, turn, session, context, balance}`，其中 `turn` / `session` 为 `{inputTokens, outputTokens, cacheReadTokens, cacheHitRatio, cost, currency, costText}`），stdout（多行用 ` · ` 压成一行）作为整行状态文本。命令未就绪或失败时沿用默认状态栏；失败只提示一次（`状态行命令失败：…`），且不清空上一次成功的文本。
- 未配置 `statusLine`、`type` 非法或缺 `command` 时沿用默认状态栏，并各给出一条 warning。余额接口按 `cacheSeconds` 缓存，失败时保留旧值并退避 30s 再试，只提示一次。
- 实现位于 `ui/statusline/`：`types.ts`（状态 JSON 类型）、`payload.ts`（`buildStatusLinePayload` / `usageStats`，费用复用 `agent/cost.ts` 的 `estimateCost` / `formatMoney` / `pricingCurrency`）、`builtin.ts`（内建 HUD 文本）、`command.ts`（`runStatusLineCommand`：`sh -c` / `cmd /c`、stdin 写 JSON、超时杀进程组）、`balance.ts`（`BalanceFetcher` + `parseBalanceResponse`，兼容 `balance_infos[].{currency,total_balance}`）、`controller.ts`（`StatusLineController`：模式判定、去重、并发合并、失败回退与提示）。TUI 在 `app.tsx` 按状态指纹调用 `controller.update()`，`controller.render()` 的文本直接交给 `StatusBar` 的 `statusText`。

键位文件不参与上述合并：TUI 单独读取 `mogongHome()/keybindings.json`（受 `MOGONG_HOME` 影响），内容为 `{ context, bindings }` 块数组（也接受单个块对象），解析失败时回落默认键位并给出 warning，见 §5.10 与 `ui/keybindings/loadUserBindings.ts`。

### 5.11.3 配置示例

```jsonc
// ~/.mogong/settings.json
{
  "provider": "deepseek",
  "model": "deepseek-flash",
  "providers": {
    "deepseek": { "apiKeyEnv": "DEEPSEEK_API_KEY" },
    "kimi": { "apiKeyEnv": "MOONSHOT_API_KEY" },
    "ollama": { "model": "qwen3-coder:30b", "contextWindow": 32768, "streamUsage": false }
  },
  "permissions": {
    "defaultMode": "default",
    "allow": ["Bash(git status:*)", "Bash(git diff:*)", "Bash(npm test:*)"],
    "deny": ["Bash(git push --force:*)"]
  },
  "hooks": {
    "PostToolUse": [
      { "matcher": "Edit|Write", "hooks": [{ "type": "command", "command": "./scripts/lint-changed.sh" }] }
    ]
  },
  "mcpServers": {
    "filesystem": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "."] }
  },
  "env": { "NODE_ENV": "test" },
  "maxTokens": 8192,
  "contextWindow": 128000,
  "autoCompact": true,
  "maxTurns": 100,
  "language": "zh",
  "webSearch": { "provider": "tavily", "apiKeyEnv": "TAVILY_API_KEY", "maxResults": 5 },
  "pluginRegistry": "https://example.com/mogong-plugins.json"
}
```

## 5.12 源码目录结构

```
mogong/
├── package.json  tsconfig.json  biome.json  .gitignore  LICENSE
├── README.md  README.cn.md
├── docs/                          设计文档：index.md + 01–08 英文（默认）；*.cn.md 中文
├── CONTRIBUTING.md  CODE_OF_CONDUCT.md  CHANGELOG.md
├── .github/                       CI workflow（Node 20/22/24）+ issue / PR 模板
├── examples/                      示例：settings、自定义命令、hooks、mock 脚本
├── scripts/provider-smoke.ts      真实端点手动冒烟脚本（npm run smoke）
├── scripts/version.ts             按 git tag 派生版本：build 写 dist/build-info.json，sync / check 维护 package.json（npm run version:sync / version:check）
├── src/
│   ├── cli.ts                     入口：子命令、引导 UI/print
│   ├── cli-args.ts                命令行参数解析与帮助文本
│   ├── core/
│   │   ├── types.ts               消息/内容块/流事件/Provider 接口
│   │   ├── messages.ts            消息构造与序列化辅助
│   │   ├── errors.ts              ProviderError / ConfigError / abort
│   │   ├── model-label.ts         模型展示名（上下文窗口 ≥1M 时追加 [1m] 后缀，仅展示用）
│   │   └── version.ts             APP_NAME、parseTagVersion、VERSION（优先读构建期 dist/build-info.json，缺失时回退 package.json）
│   ├── config/
│   │   ├── settings.ts            Settings 类型、加载、合并、解析
│   │   └── presets.ts             内置 provider 预设与别名
│   ├── providers/
│   │   ├── index.ts               createProvider 工厂
│   │   ├── openai.ts              OpenAI 兼容适配器
│   │   ├── ollama.ts              Ollama 原生 /api/chat 适配器
│   │   ├── gemini.ts              Gemini generateContent 适配器
│   │   ├── fetch-retry.ts         通用重试 fetch
│   │   ├── sse.ts                 SSE 解析器
│   │   └── mock.ts                脚本化 mock provider
│   ├── tools/
│   │   ├── types.ts               Tool/ToolContext/defineTool/ToolRegistry
│   │   ├── paths.ts               glob 匹配、目录遍历、路径解析（Windows 大小写不敏感）
│   │   ├── file-state.ts          读取状态与陈旧检测
│   │   ├── BashTool/ ReadTool/ WriteTool/ EditTool/ GlobTool/ GrepTool/ TodoWriteTool/ TaskTool/ WebFetchTool/ WebSearchTool/
│   │   │                         各工具目录（index.ts 工具定义；旧扁平文件保留 re-export 兼容）
│   │   └── index.ts               builtinTools
│   ├── tasks/background.ts        后台 Bash 任务管理（BackgroundTaskManager）
│   ├── permissions/
│   │   ├── rules.ts               规则解析与匹配
│   │   └── engine.ts              PermissionEngine、模式、危险命令表
│   ├── hooks/runner.ts
│   ├── plugins/ registry.ts install.ts   插件清单加载与合并；插件管理（list/search/add/remove）
│   ├── mcp/ client.ts http-client.ts sse-client.ts oauth.ts common.ts manager.ts
│   ├── acp/server.ts              ACP 服务端（stdio NDJSON JSON-RPC）
│   ├── acp/terminal.ts            ACP 客户端终端代理（Bash 走 terminal/*）
│   ├── acp/fs.ts                  ACP 客户端 fs 代理（Read/Write/Edit 走 fs/*）
│   ├── i18n.ts                    中英文案表与语言解析（settings.language / MOGONG_LANG）
│   ├── agent/
│   │   ├── runtime.ts             AgentRuntime、子代理
│   │   ├── loop.ts                runLoop turn 状态机
│   │   ├── context.ts             系统提示、记忆、token 估算、micro-compact
│   │   ├── compaction.ts          full compact 摘要
│   │   ├── memory.ts              项目级跨会话记忆（/remember）
│   │   └── cost.ts                价格表与费用估算
│   ├── commands/registry.ts       slash 命令与自定义命令
│   ├── session/store.ts
│   ├── ui/
│   │   ├── app.tsx                Ink TUI 编排层（事件循环 + 状态编排）
│   │   ├── components.tsx         兼容 barrel（re-export 组件与纯函数）
│   │   ├── layout.ts              wrapLines / inputRows / wrapToLines
│   │   ├── message-format.ts      消息摘要/格式化/折叠/展开判定纯函数
│   │   ├── types/message.ts       TranscriptItem / LiveState / ApprovalState 等消息类型
│   │   ├── components/
│   │   │   ├── messages/          AssistantTextMessage/AssistantThinkingMessage/AssistantToolUseMessage/
│   │   │   │                      TurnSummaryMessage/BackgroundNotificationMessage/TurnDurationMessage/
│   │   │   │                      UserPromptMessage/SystemMessage/TodoMessage/BannerMessage + Messages
│   │   │   ├── MarkdownView.tsx   Markdown 渲染组件
│   │   │   ├── PromptInput/       PromptInput(InputBox)、PromptInputFooter、HistorySearchInput、PromptInputFooterSuggestions、inputBuffer/inputPaste、historySearch、usePromptInputBuffer/useInputHistory/useHistorySearch/usePromptSuggestions/usePromptPaste/usePromptInputPlaceholder
│   │   │   ├── Spinner/           SpinnerGlyph、SpinnerAnimationRow、verbs
│   │   │   ├── shell/             运行中 Bash 命令预览（bashLive、BashCommandPreview）
│   │   │   ├── transcript/        TranscriptViewport、SelectionHighlight、rows 行高估算
│   │   │   ├── LiveView.tsx ApprovalPrompt.tsx ModelPicker.tsx StatusBar.tsx TipLine.tsx JumpToBottomHint.tsx
│   │   ├── hooks/                 useTranscriptViewport、useTextSelection、useCopyOnSelect、useExpansionState、useKeybindings、useVirtualScroll（垫片，re-export useTranscriptViewport）
│   │   ├── ink/                   scrollBox（滚动布局 + overscan + SGR 鼠标解析）、selection（选区状态机）、components/ScrollBox.tsx
│   │   ├── keybindings/           types、parser、resolver、validate、schema、defaultBindings、loadUserBindings、shortcutFormat、useShortcutDisplay
│   │   ├── history-search.ts      垫片，re-export components/PromptInput/historySearch
│   │   ├── input-buffer.ts scroll.ts selection.ts  垫片，分别 re-export components/PromptInput/inputBuffer、ink/scrollBox、ink/selection
│   │   ├── toolResults/           ToolResultMessage、BashToolResultMessage、GenericToolResultMessage、ToolResultLines
│   │   ├── design-system/         KeyboardShortcutHint
│   │   └── print.ts               headless 运行器
│   └── utils/ diff.ts frontmatter.ts clipboard.ts markdown.ts  行级 diff；frontmatter 解析；剪贴板（原生 / tmux / OSC 52）；Markdown 解析为带样式 span
├── scripts/ provider-smoke.ts demo-cast.ts  真实端点冒烟；生成 asciinema .cast 演示
└── tests/                         vitest 用例（unit + MockProvider 集成 + MCP / SSE / OAuth fixture + CLI 冒烟）
```

## 5.13 测试策略（vitest）

| 层   | 测试内容                                                                                                                 | 手段                                   |
| ---- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------- |
| 单元 | 权限规则解析/匹配、判定顺序与模式                                                                                        | 纯函数断言                             |
| 单元 | settings 分层合并、provider/model 解析与预设合并                                                                         | 临时目录 + 假 env                      |
| 单元 | SSE 解析（多行 data、CRLF、注释、UTF-8 跨块、无尾空行）                                                                  | 构造 `ReadableStream`                  |
| 单元 | OpenAI 兼容适配器：请求体映射、分片 tool_calls 拼装、reasoning 字段、usage、非法 JSON、重试与错误映射                    | 注入假 `fetchFn` 返回 SSE 流           |
| 单元 | 工具：Read/Write/Edit（唯一性、先读后改、陈旧校验）、Glob/Grep、Bash（超时、非零退出、输出截断）                         | 临时工作目录                           |
| 单元 | 记忆加载与 `@import`、token 估算（中英文）、micro/full compact                                                           | 临时目录 + MockProvider                |
| 单元 | SessionStore：追加、重放、compact 重置、按目录隔离与列表                                                                 | 临时 `MOGONG_HOME`                     |
| 集成 | **MockProvider 驱动完整循环**：脚本化 tool_use → 真实工具落盘 → 最终文本；事件序列、会话 JSONL、用量                     | AgentRuntime + 自动批准 Approver       |
| 集成 | 权限拒绝、hook 阻断（exit 2）、abort 中断（补中断结果）、`maxTurns`、压缩触发                                            | 同上                                   |
| 集成 | 子代理 Task（explore 只读、返回报告）                                                                                    | MockProvider 脚本                      |
| 集成 | MCP 客户端：fixture stdio server 的 tools/list、tools/call、失败隔离                                                     | 子进程                                 |
| 集成 | 并行只读工具调度：同消息内多个只读工具并发、结果按原顺序回填；写工具串行                                                 | 自定义 sleep 工具 + `runAgentLoop`     |
| 单元 | 原生适配器：Ollama `/api/chat`（NDJSON）、Gemini `generateContent`（SSE）的请求映射与流解析                              | 假 `fetchFn`                           |
| 集成 | 内建 slash 命令、自定义命令、插件命令、SessionStart/Stop hooks、Skills 索引、`/remember`、`/rewind`                      | 临时目录 + MockProvider                |
| 集成 | MCP Streamable HTTP：会话头、JSON 与 SSE 响应、close DELETE、resources / prompts、失败隔离                               | 本地 http server fixture               |
| 集成 | MCP legacy SSE：endpoint 握手、工具 / 资源 / 提示词调用                                                                  | 本地 http server fixture（SSE 长连接） |
| 集成 | MCP OAuth：元数据发现、动态注册、PKCE 校验、401 刷新重试、令牌落盘复用                                                   | 本地 mock OAuth + MCP server           |
| 集成 | WebSearch：Tavily / Brave / 自定义端点请求与解析、无 Key 报错                                                            | 假 `fetchFn`                           |
| 集成 | 插件安装：本地目录 / 索引安装、列表、卸载与路径校验                                                                      | 临时目录                               |
| 集成 | ACP 服务端：initialize、session/new、session/load（恢复 + 历史回放）、session/prompt、授权握手、tool_call 更新、错误码、客户端终端代理（terminal/* 调用、超时后 kill）、客户端 fs 代理（fs/read_text_file、fs/write_text_file、Edit 读改回写、按能力开关） | PassThrough 流 + MockProvider          |
| 单元 | i18n：语言解析优先级、中英文案切换与参数替换                                                                             | 纯函数断言                             |
| 冒烟 | CLI `-p` 使用 mock provider（text/json/stream-json 输出、退出码）、`mcp` / `plugin` / `acp` / 子命令、英文帮助与配置错误 | 子进程运行 dist/cli.js                 |

原则：所有测试不访问网络、不需要真实 API Key；`MOGONG_HOME` 指向临时目录保证隔离。

---
