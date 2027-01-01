# 5. Technical Architecture

> Mogong design docs · Part 5 of 7 · v0.2.0 (2027-01-01) · [中文](05-technical-architecture.cn.md) · [Back to index](index.md) · Section numbers run continuously across all docs (§5.x)

## 5.1 Layered Architecture

```
┌────────── Entry layer (src/cli.ts) ──────────────────────────┐
│  arg parsing · config loading & merge · bootstrap            │
│  subcommands: sessions / config / mcp / plugin / acp         │
└──┬──────────────────────┬─────────────────┬──────────────────┘
   │                      │                 │
   Ink TUI                headless          ACP server
   (ui/app.tsx)           (ui/print.ts)     (acp/server.ts)
   - scroll viewport      - text / json /   - session/update
     (folded <-> detail)    stream-json       events
   - approval / input     - logs on stderr  - editors / IDEs
   │                      │                 │
   └── all three consume only the AgentEvent stream ──┘
┌──▼──────────────────────▼─────────────────▼──────────────────┐
│                Agent Runtime (agent/runtime.ts)             │
│  holds: history · usage totals · provider/model ·           │
│         permissions · tools                                 │
│  methods: send(prompt) → AgentEvent* · compact() · abort()  │
│           switchModel() · reset() · loadSession()           │
│                                                             │
│  ┌───────────────┐ ┌───────────────┐ ┌───────────────────┐  │
│  │ Agent Loop    │ │ Context       │ │ Session Store     │  │
│  │ (loop.ts)     │ │ (context.ts / │ │ (session/store.ts)│  │
│  │ turn state    │ │  compaction)  │ │ JSONL append log  │  │
│  │ machine       │ │               │ │                   │  │
│  ├───────────────┤ ├───────────────┤ ├───────────────────┤  │
│  │ Tool Registry │ │ Permission    │ │ Hook Runner       │  │
│  │ (tools/*)     │ │ Engine        │ │ (hooks/runner.ts) │  │
│  └───────────────┘ └───────────────┘ └───────────────────┘  │
└──────┬────────────────────┬─────────────────────────────────┘
       │                    │
┌──────▼─────────┐  ┌───────▼──────────┐  ┌──────────────────┐
│ Provider layer  │  │ MCP Manager      │  │ Config layer      │
│ providers/*     │  │ mcp/client.ts    │  │ config/settings   │
│ unified         │  │ stdio JSON-RPC   │  │ layered + presets │
│ Provider iface  │  │ → mcp__srv__tool │  │ + merge           │
└─────────────────┘  └──────────────────┘  └──────────────────┘
```

Dependencies point downward for the most part: `ui → agent → {providers, tools, permissions, hooks, mcp, session, config} → core`; `core` depends on no other module. Known cross-layer exceptions (none of which form a runtime cycle): `providers` uses `config/settings` at runtime (`resolveApiKey` / `isLocalBaseUrl`), not types only; `config/settings` depends on `i18n` and type-only imports `mcp/oauth`; `mcp` reuses `parseSSE` from `providers/sse` and depends on `tools/types` plus a type-only import of `commands/registry`; `tools` and `agent` both depend on `tasks/background` (and `agent` also on `plugins/registry`); `ui` additionally depends directly on `tools` (tool result rendering), `permissions`, `commands`, `tasks`, `config` and `utils`. `agent` never imports `mcp`, so there is no `agent ↔ mcp` cycle. There are three consumers of `AgentEvent`: the TUI, headless (`ui/print.ts`) and the ACP server (`acp/server.ts`).

## 5.2 Core Data Model (`src/core/`)

### 5.2.1 Messages & Content Blocks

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

- The canonical model has only two roles: `user` / `assistant`. Tool results live in **`tool_result` blocks inside a user message**, paired one-to-one with the `tool_use` blocks of the preceding assistant message
- `thinking` blocks hold reasoning returned by the model; they are for display and same-endpoint echo only, never required
- `rawArguments`: when upstream returns tool arguments that are not a valid JSON object, `input` becomes `{}` and the raw text is stored here. The loop then returns a "tool arguments are not valid JSON" tool error and **never executes a tool with empty arguments**

### 5.2.2 Provider Interface & Stream Events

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

Contract: every `stream()` emits exactly one `done` event whose `message` is the complete assistant message **already assembled** by the adapter (text, thinking and tool-call arguments parsed). Neither the loop nor the UI does any JSON stitching. Errors are thrown as `ProviderError` (with `status`, `retryable`, `provider`); user aborts throw an abort-class error (detected by `isAbortError`).

## 5.3 Provider Abstraction Layer (`src/providers/`)

### 5.3.1 Why "OpenAI-compatible protocol first"

- DeepSeek, Qwen (DashScope compatible mode), Zhipu GLM, Kimi, MiniMax, SiliconFlow and Volcengine Ark in China; OpenAI and OpenRouter abroad; Ollama, vLLM and LM Studio locally — all offer `/chat/completions` + SSE streaming + `tools` / `tool_calls`
- Switching vendors = editing a profile; adding a native protocol = adding one `Provider` implementation, with zero changes to upper layers
- No `openai` SDK: SSE parsing is ~100 hand-written lines, and retries, errors and request bodies stay in our own hands

### 5.3.2 Provider Profile

```ts
interface ProviderProfile {
  type?: 'openai-compatible' | 'ollama' | 'ollama-native' | 'gemini' | 'mock'; // default: openai-compatible
  baseUrl?: string; // e.g. https://api.deepseek.com/v1
  apiKey?: string; // key inline (not recommended in git)
  apiKeyEnv?: string; // read the key from env, e.g. DEEPSEEK_API_KEY
  model?: string; // default model for this provider
  models?: string[]; // candidates shown by /model
  contextWindow?: number;
  maxTokens?: number; // response cap, default 8192
  temperature?: number;
  streamUsage?: boolean; // send stream_options.include_usage, default true
  maxTokensField?: 'max_tokens' | 'max_completion_tokens'; // default max_tokens
  headers?: Record<string, string>;
  extraBody?: Record<string, unknown>; // merged into the request body
  scriptPath?: string; // mock only
  script?: MockTurn[]; // mock only
  timeoutMs?: number;
}
```

API key resolution order: `profile.apiKey` → `env[profile.apiKeyEnv]` → `env.MOGONG_API_KEY` → local addresses (localhost / 127.0.0.1) need no key.

### 5.3.3 Built-in Presets (`config/presets.ts`)

| Name          | Aliases           | Default baseUrl                                     | Key env var           | Default model             |
| ------------- | ----------------- | --------------------------------------------------- | --------------------- | ------------------------- |
| `deepseek`    | —                 | `https://api.deepseek.com/v1`                       | `DEEPSEEK_API_KEY`    | `deepseek-flash`          |
| `qwen`        | `dashscope`       | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `DASHSCOPE_API_KEY`   | `qwen-plus`               |
| `zhipu`       | `glm`, `bigmodel` | `https://open.bigmodel.cn/api/paas/v4`              | `ZHIPUAI_API_KEY`     | `glm-4.6`                 |
| `kimi`        | `moonshot`        | `https://api.moonshot.cn/v1`                        | `MOONSHOT_API_KEY`    | `kimi-k2-turbo-preview`   |
| `minimax`     | —                 | `https://api.minimaxi.com/v1`                       | `MINIMAX_API_KEY`     | `MiniMax-M2`              |
| `siliconflow` | —                 | `https://api.siliconflow.cn/v1`                     | `SILICONFLOW_API_KEY` | `deepseek-ai/DeepSeek-V3` |
| `openrouter`  | —                 | `https://openrouter.ai/api/v1`                      | `OPENROUTER_API_KEY`  | must be set by user       |
| `openai`      | —                 | `https://api.openai.com/v1`                         | `OPENAI_API_KEY`      | must be set by user       |
| `gemini`      | —                 | `https://generativelanguage.googleapis.com`         | `GEMINI_API_KEY`      | `gemini-2.5-pro`          |
| `ollama`      | —                 | `http://localhost:11434/v1`                         | no key                | must be set by user       |
| `mock`        | —                 | —                                                   | —                     | `mock`                    |

> Presets are just templates: the user's `settings.providers.<name>` is merged field-by-field over the preset (user wins). The `ollama` preset uses the `/v1` compatible endpoint; native adapters are built in: `type: "ollama-native"` (Ollama `/api/chat`, NDJSON) and `type: "gemini"` (Gemini `generateContent`, SSE — the `gemini` preset). Endpoint compatibility and verification notes: [providers.md](providers.md).

**Provider selection order**: `--provider` > `MOGONG_PROVIDER` > `settings.provider` > auto-detect (a configured profile that has a key, or a preset whose key env var exists).  
**Model selection order**: `--model` > `MOGONG_MODEL` > `settings.model` > `profile.model`. When missing, a `ConfigError` with examples is raised. The literal value `default` is an alias meaning “use the default model”: it is skipped at every level and falls through to the provider's preset default (e.g. `deepseek-flash` for `deepseek`); it is never sent to the endpoint as a model name. `/model default` switches back to the default model at runtime, and the `/model` picker lists a `default (<resolved>)` entry when the provider has a default. When the alias is in effect, the TUI banner, status bar and `/model` output show `default (<resolved model>)` (e.g. `deepseek/default (deepseek-flash)`), matching the picker; `mogong config` exposes `resolved.modelAlias`.

### 5.3.4 OpenAI-Compatible Adapter (`providers/openai.ts` + `providers/sse.ts`)

**Protocol mapping**:

```jsonc
{
  "model": "...",
  "messages": [
    { "role": "system", "content": "..." },
    // canonical message → protocol message:
    // assistant: { role:"assistant", content: text|null, tool_calls:[{id,type:"function",function:{name,arguments}}] }
    // user:      first emit each tool_result as { role:"tool", tool_call_id, content }
    //            then emit the text as { role:"user", content }
  ],
  "stream": true,
  "stream_options": { "include_usage": true },
  "tools": [{ "type": "function", "function": { "name", "description", "parameters": <input JSON Schema> } }],
  "max_tokens": 8192
  // ..., extraBody is merged last and can override any field above
}
```

**Streaming parse & tolerance** (details in the §4.4 matrix): accumulate fragments by `tool_calls[].index`, recognize `reasoning_content` / `reasoning`, protect via `rawArguments`, read usage with fallback, map `finish_reason`, error on empty responses, retries (429/408/409/5xx/network errors up to 2 times, exponential backoff + jitter, honoring `retry-after`, never mid-stream), HTTP errors (401/404/429 get readable guidance with a response snippet).

**SSE parser** (`sse.ts`): follows the SSE spec for `data:` / `event:` fields, `:` comment lines, `\r\n`, multi-line data, streams ending without a trailing blank line, UTF-8 across chunk boundaries, and terminates on `data: [DONE]`.

### 5.3.5 Native Adapters (Ollama native / Gemini), Ollama-compatible & Mock

- **ollama**: `type: 'ollama'` reuses the OpenAI-compatible adapter with default `baseUrl=http://localhost:11434/v1` and no auth
- **ollama-native** (`providers/ollama.ts`): Ollama native `/api/chat`, default `baseUrl=http://localhost:11434`; NDJSON streaming (`message.thinking` → thinking deltas, `message.content` → text, `message.tool_calls` object arguments → tool_use, `prompt_eval_count`/`eval_count` → usage); tool results in history are linked by `tool_name`
- **gemini** (`providers/gemini.ts`): Gemini native `v1beta/models/<model>:streamGenerateContent?alt=sse` with `x-goog-api-key`; `systemInstruction`, `functionDeclarations` / `functionResponse` (tool names mapped from tool_use ids); `thought: true` parts → thinking deltas; `usageMetadata` → usage; `finishReason` mapped to `StopReason`
- **mock**: scripted fake model emitting text / thinking / tool_use per turn from `script` (or a JSON file at `scriptPath`); repeats the last turn when exhausted; used for end-to-end tests, offline demos and CI

## 5.4 Agent Runtime & Loop (`src/agent/`)

### 5.4.1 Runtime Responsibilities (`runtime.ts`)

| Member                                    | Description                                                                                          |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `send(prompt)`                            | Async generator yielding `AgentEvent`; runs the UserPromptSubmit hook, persists, and drives the loop |
| `abort()`                                 | Interrupts the current run (AbortController)                                                         |
| `compact(instructions?)`                  | Manually compact history and persist a compact event                                                 |
| `reset()`                                 | `/clear`: wipe history, start a new session file, reset usage                                        |
| `switchModel(providerName, model)`        | `/model`: hot-switch provider/model (rebuilds profile/Provider)                                      |
| `loadSession(filePath)`                   | `/resume`: rebuild history and session from JSONL                                                    |
| `history` / `usage` / `contextEstimate()` | Power the status bar, `/cost` and compaction decisions                                               |
| `runSubagent(req)`                        | Called by the `Task` tool; runs a sub-loop in an isolated context                                    |
| `approver`                                | Assignable approval callback (interactive in TUI, non-interactive in print mode)                     |

### 5.4.2 AgentEvent Stream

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

### 5.4.3 Turn State Machine

```
User input
  │ UserPromptSubmit hook (may block / inject additionalContext)
  │ append user message → persist
  ▼
┌─→ turn_start
│   │ ① Estimate context: above 80% of the window → micro-compact → still over → LLM summary compaction → persist compact event
│   │ ② provider.stream(system, history, tools)
│   │      text_delta / thinking_delta → pass through
│   │      done → assistant message (usage normalized)
│   │ ③ append assistant message → persist → emit message event
│   │ ④ Termination checks:
│   │      stopReason == refusal            → finish (no tools run)
│   │      no tool_use blocks               → Stop hook → done('completed')
│   │      max_tokens with tool_use         → each tool gets a "truncated args" error (not executed)
│   │ ⑤ Execute tools one by one (see 5.4.5)
│   │ ⑥ Collect tool_result blocks into one user message → persist
└───┴── next turn (until maxTurns → done('max_turns'))
```

### 5.4.4 Usage Normalization & Cost

- The `usage` of every `message` event is added to `runtime.usage` and persisted with the message entry
- When a provider doesn't report usage: `inputTokens = estimate(system + messages + tools)`, `outputTokens = estimate(assistant message)`
- `cost.ts` carries a reference price table for common models (USD per million tokens: input, output); `/cost` shows cumulative tokens and estimated cost; unknown models show tokens only

### 5.4.5 Tool Execution & Concurrency

When one assistant message contains several **read-only, `concurrencySafe` calls that are allowed outright (no approval needed)**, they run as one concurrent batch (`Promise.all`); their events and `tool_result` blocks are replayed / filled in the original tool order. Writes, calls that need approval, and calls with truncated arguments stay sequential.

A single tool call:

```
tool_use block
 1. Look up the tool (not registered → tool_result error listing available tools)
 2. Input validation: invalid rawArguments → error; tool.validate(input) failure → error (zod issues rendered readably)
 3. PreToolUse hook (matcher on tool name) → if blocked, return an error result
 4. Permission check permissions.check()
      allow → proceed
      ask   → call the approver (TUI shows the approval box; print mode denies by default)
      deny  → error result "Permission denied: reason"
 5. tool.execute(input, ctx) (with signal; exceptions become is_error results)
 6. PostToolUse hook (observe / feedback)
 7. Emit tool_end event → tool_result block goes into the results to collect
```

**Edge cases**:

| Scenario           | Behavior                                                                                                                                                                                                                           |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| User abort         | Any tool not run / interrupted gets an `is_error: true` `tool_result` reading "Interrupted by user", persisted before ending — keeps history valid for the OpenAI protocol (assistant.tool_calls must have matching tool messages) |
| Model call failure | `notice(error)` + `done('error')`; history stays as before the interruption; the user can type again                                                                                                                               |
| Tool throws        | Caught and returned as `tool_result(is_error)` for the model to correct itself; the loop keeps going                                                                                                                               |
| Unknown stopReason | No tool calls means done                                                                                                                                                                                                           |

### 5.4.6 Subagents (`Task` Tool)

- Parameters: `{ description, prompt, subagent_type?: 'general-purpose' | 'explore' }`
- The sub-loop is the same function as the main loop: fresh history `[user(prompt)]`, a separate system prompt (subagents cannot ask the user; they must finish and report)
- Tool sets: `general-purpose` = all built-in tools except `Task` + MCP tools; `explore` = `Read / Glob / Grep / WebFetch / WebSearch` (read-only)
- Shares the main session's permission engine, approver, hooks and file-read state; subagent messages are **not written** to the main session JSONL — only the final assistant text is returned as the `Task` `tool_result`
- Subagent token usage rolls into the main `usage` (an extra `usage` log entry)
- Nesting depth max 2; sub-loop `maxTurns = 30`

## 5.5 Tool System (`src/tools/`)

### 5.5.1 Tool Interface & `defineTool`

```ts
interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>; // JSON Schema shown to the model (generated from zod)
  readOnly: boolean; // read-only → auto-allowed by default
  concurrencySafe: boolean;
  validate(input: unknown): { ok: true; value: any } | { ok: false; error: string };
  execute(input: any, ctx: ToolContext): Promise<ToolResult>;
  formatSummary?(input: any): string; // summary for UI / approval box
  getResource?(input: any): string | undefined; // for permission rule matching (command / URL etc.)
  getPaths?(input: any): string[]; // paths involved (cwd boundary check)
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

`defineTool({ name, description, schema: z.ZodType, readOnly, concurrencySafe, execute, ... })` generates `inputSchema` from zod (minus `$schema`) and implements `validate`. **One schema serves as** the tool definition for the model, runtime input validation, permission resource extraction and UI summary source. MCP bridge tools supply JSON Schema directly with a pass-through `validate`.

### 5.5.2 Built-in Tools

| Tool        | Input (zod)                                                                                                                                    | Read-only | Key behaviors                                                                                                                                                                                                                                                                                                |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Read`      | `file_path`, `offset?` (start line, 1-based), `limit?` (default 1500 lines)                                                                    | ✓         | Line-numbered (`%6d\t`); lines over 2000 chars truncated; binary (NUL) files rejected; directory rejected; records mtime/size in `fileState`                                                                                                                                                                 |
| `Write`     | `file_path`, `content`                                                                                                                         | ✗         | Creates parent directories; reports "created/overwritten + bytes + lines"; updates `fileState`                                                                                                                                                                                                               |
| `Edit`      | `file_path`, `old_string`, `new_string`, `replace_all?`                                                                                        | ✗         | Exact string replacement; requires the file to have been **Read first** and unchanged externally (mtime match); `old_string` must be unique (unless `replace_all`); returns a diff preview                                                                                                                   |
| `Bash`      | `command`, `timeout?` (ms, default 120s, max 600s), `description?`                                                                             | ✗         | Runs `bash -c` in `cwd` in its own process group; timeout/abort kills the whole group; stdout/stderr capped at 30k chars each (head + tail); output is `Exit code` + stdout + stderr; non-zero exit is `is_error`; on Windows it uses `cmd.exe /d /s /c` and kills the tree with `taskkill /T /F`            |
| `Glob`      | `pattern`, `path?`                                                                                                                             | ✓         | Self-implemented glob→regex (`*`, `**`, `?`, `{a,b}`); skips `node_modules/.git/dist/build/...` by default; newest mtime first, max 200                                                                                                                                                                      |
| `Grep`      | `pattern` (regex), `path?`, `glob?`, `output_mode?` (`content` / `files_with_matches` / `count`, default `files_with_matches`), `ignore_case?` | ✓         | Self-implemented walk + line-by-line regex; skips binary files and ignored dirs; max 200 files / 500 matches                                                                                                                                                                                                 |
| `TodoWrite` | `todos: [{content, status: pending\|in_progress\|completed, activeForm?}]`                                                                     | ✓         | Updates session todos; the loop emits a `todos` event; no approval needed                                                                                                                                                                                                                                    |
| `Task`      | `description`, `prompt`, `subagent_type?`                                                                                                      | ✗         | Calls `ctx.spawnSubagent` and returns the subagent's final report                                                                                                                                                                                                                                            |
| `WebFetch`  | `url`                                                                                                                                          | ✓         | http(s) only; strips script/style/tags and decodes common entities to plain text; max 50k chars; timeout and `User-Agent`                                                                                                                                                                                    |
| `WebSearch` | `query`, `maxResults?` (1–10, default from config or 5)                                                                                        | ✓         | Pluggable search providers: `tavily` (POST + `api_key`), `brave` (GET + `X-Subscription-Token`), `custom` (POST `{query, max_results}` + optional Bearer); configured via `settings.webSearch` or auto-detected `TAVILY_API_KEY` / `BRAVE_API_KEY`; returns title / URL / snippet, total capped at 15k chars |

> Roadmap: `NotebookEdit`, a Skills-loading tool, background task management.

### 5.5.3 Security Details

- **Path safety**: `resolveInputPath` expands `~` and resolves against `cwd`; before writes, `realpath` (for new files: realpath of the parent + file name) ensures the real path cannot escape cwd (the permission engine escalates that to ask); writes to `.git/` and `~/.mogong/` are denied by hard rules
- **Read/write consistency**: `FileStateTracker` (`file-state.ts`) records each file's `mtimeMs/size`. `Edit` without a prior read → rejected; file changed externally after reading → asks to read again
- **Bash process management**: `spawn('/bin/bash', ['-c', cmd], { detached: true })`, `process.kill(-pid, 'SIGKILL')` kills the whole process group; injects `MOGONG_SESSION_ID` and `settings.env`
- **Output caps**: every tool result has a character cap (30k–50k); over the cap is truncated with the original size noted

## 5.6 Permission System (`src/permissions/`)

### 5.6.1 Permission Modes

| Mode                | Behavior                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------- |
| `default`           | Read-only tools are auto-allowed; side-effecting tools (Write/Edit/Bash etc.) need approval |
| `acceptEdits`       | Like default, but auto-allows `Edit` / `Write`                                              |
| `plan`              | Read-only analysis mode: every non-read-only tool is denied ("plan mode is read-only")      |
| `bypassPermissions` | Everything except built-in hard denials is allowed (yolo; use with care)                    |

Mode source: `--permission-mode` > `MOGONG_PERMISSION_MODE` > `settings.permissions.defaultMode` > `default`.

### 5.6.2 Rule Syntax

Rule strings are `Tool` or `Tool(spec)`, for example:

```
Read                        # every Read call
Edit(src/**)                # only under the src directory
Bash(git status:*)          # commands starting with "git status" (: suffix = prefix wildcard)
Bash(npm test:*)            # "npm test" or "npm test -- --watch"
mcp__github__create_issue   # full MCP tool name
mcp__github__*              # all tools of one MCP server
mcp__github                 # same as above (prefix match when there is no wildcard)
```

**Matching semantics**:

- Tool name: exact, `*`, or glob (`*` matches any characters)
- `Bash` spec: `xxx:*` → the command equals `xxx` or starts with `xxx `; otherwise the whole command must match exactly (after trim)
- File tools (`Read/Write/Edit/Glob/Grep`) spec: path wildcard matched relative to cwd; a spec starting with `~` or `/` matches absolute paths; a pattern without `/` also matches the basename
- Other tools: the spec is a glob matched against `JSON.stringify(input)`

Rule sources: `settings.permissions.{allow,deny,ask}` (merged across global + project + local), CLI `--allowedTools` / `--disallowedTools`, and in-session "always allow" (`a`). Every rule carries a `source` tag for `/permissions`.

### 5.6.3 Decision Order (`engine.check`)

```
1. Built-in hard denials: dangerous Bash commands (rm -rf / or ~, mkfs, dd of=/dev/…,
   block-device writes, shutdown/reboot, fork bomb), writes to .git/, writes to
   ~/.mogong/ config — deny
2. User deny rule matches — deny
3. User ask rule matches — ask
4. User allow rule matches — allow
5. Path out of bounds: any real path from getPaths() outside cwd — ask ("path is outside the working directory")
6. Mode defaults:
   plan              → readOnly ? allow : deny("plan mode is read-only")
   bypassPermissions → allow
   readOnly          → allow
   acceptEdits and Edit/Write → allow
   otherwise         → ask ("needs user approval")
```

The engine is a pure class `PermissionEngine` (cwd, rules and mode injected in the constructor) and never touches the terminal; approval is injected via `Approver`:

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

- TUI: the approval box shows tool name, summary and reason; `y`/Enter allows once, `a` always allows for this session (added to the engine as a session rule), `n`/Esc denies with an optional reason passed back to the model
- Headless (`-p`): the non-interactive Approver always denies and explains "add --allowedTools or --permission-mode"

## 5.7 Context Management (`agent/context.ts`, `agent/compaction.ts`)

### 5.7.1 System Prompt Assembly

```
 Role & goal      You are Mogong (墨工) … an AI coding agent in the terminal
 Environment      cwd, platform, date, model, provider, shell
 Guidelines       concise and direct; cite code as path:line; never fabricate; read before editing;
                  use TodoWrite for multi-step tasks; prefer Edit over Write; no unrequested git commit;
                  verify changes (tests/build); adapt when the user rejects a tool
 Tool conventions which tool when, handling empty output
 Permissions      tools may be denied; never try to bypass the permission system
 Memory files     ← loadMemoryFiles(): global → ancestor dirs → cwd → project MEMORY.md
 Skills index     ← loadSkillsIndex(): plugin skills → ~/.mogong/skills → .mogong/skills
```

**Memory loading** (`loadMemoryFiles(cwd)`):

1. Global: `~/.mogong/MOGONG.md` (falls back to `AGENTS.md` if absent)
2. Working-directory chain: for every directory from the repo root down to cwd, take the first existing file in the order `MOGONG.md` → `AGENTS.md` → `CLAUDE.md`
3. `@path` import expansion: an inline `@relative-path` (or `@~/...`) outside code fences that points to an existing file is inlined recursively (resolved relative to that file's directory; max depth 5; a `seen` set prevents cycles)
4. Project-level cross-session memory: `~/.mogong/projects/<key>/MEMORY.md` (written by `/remember`, kept across sessions)
5. Skills: the index (name + description + path) of `.mogong/skills/<name>/SKILL.md` (plus user / plugin dirs) goes into the system prompt; the model `Read`s the body on demand
6. Total length cap (60k chars by default); over the cap is truncated with a note

### 5.7.2 Token Estimation (CJK-aware)

```ts
estimateTextTokens(text): sum per code point —
  CJK characters (Han, kana, hangul, full-width symbols) ≈ 1.0 token/char;
  other characters ≈ 0.27 token/char (≈3.7 chars/token); round up
estimateMessageTokens(msg): 4 + Σ block estimates (text/thinking by text;
  tool_use = name + JSON.stringify(input); tool_result by content)
estimateConversationTokens(system, messages, tools):
  system + Σ messages + tools JSON estimate + 16
```

Usage reported by the provider wins; estimation is only used for compaction decisions and as fallback. Context usage % = `estimateConversationTokens / contextWindow` (`contextWindow` = `profile.contextWindow ?? settings.contextWindow ?? 128000`).

### 5.7.3 Two-Level Compaction

Checked before every model call (when `autoCompact !== false`):

1. **micro-compact** (free, semantics-preserving): keep only the most recent 4 messages; in older messages any `tool_result` longer than 1500 chars is replaced with `[tool result cleared to save context, original size N chars]`. Re-estimate after clearing; if below the threshold, step 2 is skipped
2. **full compact** (LLM summary): when the estimate is still > 80% of the window:
   - Pick the kept tail: walk backwards from the newest message, up to `min(15% of window, 20000 tokens)`, on message boundaries (compacted history = `[compactedSummaryMessage(summary), ...tail]`)
   - Summary request: same provider, no tools, system = "summary system prompt", user = `transcriptText(remaining history)` + optional user instructions (`/compact <instructions>`)
   - Replace in-memory history with the summary; **append** a `compact{summary, kept, dropped}` log entry; emit a `compact` event (the summary request's usage is counted in the totals and the session `usage` entry)
   - Summary failure: emit `notice(warn)` and continue this turn without compacting
3. Manual `/compact [instructions]` takes the same full-compact path; with too few messages (≤2) it reports "nothing to compact"

Compacted history **starts with a user message** (the summary message) to stay protocol-compatible.

## 5.8 Extension Mechanisms

### 5.8.1 Hooks (`src/hooks/runner.ts`)

```jsonc
"hooks": {
  "PreToolUse": [
    { "matcher": "Bash|Edit",              // tool-name regex (full match); omitted/empty = all
      "hooks": [ { "type": "command", "command": "./scripts/check.sh", "timeout": 60 } ] }
  ],
  "PostToolUse":      [ /* same shape; payload includes tool_response */ ],
  "UserPromptSubmit": [ { "hooks": [ /* payload includes prompt */ ] } ],
  "SessionStart":     [ { "hooks": [] } ],
  "Stop":             [ { "hooks": [] } ]
}
```

- Execution: `sh -c <command>`, `cwd` is the project directory, environment is `process.env + settings.env`
- **Input**: JSON payload `{hook_event_name, session_id, cwd, tool_name?, tool_input?, tool_response?, prompt?}` written to stdin, then stdin is closed
- **Output & exit codes**:

| Exit code / output                            | Semantics                                                                                                                                                        |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`                                           | Success; if stdout is JSON: `decision: "block"` → block and use `reason`; `additionalContext` (or `hookSpecificOutput.additionalContext`) is appended as context |
| `2`                                           | Block: stderr text is the reason (PreToolUse → the tool does not run and gets an error result; UserPromptSubmit → the submission is cancelled)                   |
| other / timeout (default 60s) / spawn failure | Non-blocking: record `notice(warn)` and continue                                                                                                                 |

- If the matcher fails to compile it is treated as an exact match; non-tool events ignore the matcher

### 5.8.2 MCP (`src/mcp/`)

- Configuration: `settings.mcpServers` merged with the project-root `.mcp.json` (`{ "mcpServers": { ... } }`):

```jsonc
"mcpServers": {
  "filesystem": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "."],
                  "env": {}, "cwd": ".", "timeoutMs": 60000, "disabled": false }
}
```

- New config fields: `type: "http" | "sse"` and `oauth: true | { clientId?, clientSecret?, scopes?, redirectPort?, authorizationUrl?, tokenUrl?, registrationUrl? }`
- Transport: **stdio** (`type: "stdio"` or omitted, requires `command`), newline-delimited JSON-RPC 2.0 (`JSON.stringify(msg) + "\n"`)
- Transport: **Streamable HTTP** (`type: "http"` + `url`, optional `headers`) — one POST per JSON-RPC message (`Accept: application/json, text/event-stream`); the response is either a single JSON message or an SSE stream; `Mcp-Session-Id` is stored and echoed on later requests, and `close()` sends `DELETE` to end the session
- Transport: **legacy HTTP+SSE** (`type: "sse"` + `url`, `src/mcp/sse-client.ts`) — GET opens an event stream and awaits the message endpoint given by `event: endpoint` (relative URLs allowed); JSON-RPC requests are POSTed there and responses are matched by id from SSE `message` events
- Handshake: `initialize` (`protocolVersion: "2025-06-18"`, `clientInfo: {name:"mogong", version}`) → notification `notifications/initialized`
- Capabilities: `tools/list` (cursor pagination, max 50 pages), `tools/call` (concatenates `content[]` text; images noted as `[image: mime]`; `structuredContent` serialized when it is the only content); `resources/list` + `resources/read`, `prompts/list` + `prompts/get` (method not found silently treated as empty); `ping` answered with `{}`; `roots/list` returns empty; unknown server requests get `-32601`
- OAuth (`src/mcp/oauth.ts`): with `oauth` enabled, probe `/.well-known/oauth-protected-resource` (RFC 9728) for the authorization server, then read `/.well-known/oauth-authorization-server` (RFC 8414); without a `clientId` use dynamic client registration (RFC 7591); authorization code + PKCE (S256) + a local `127.0.0.1` callback (opens the browser; without a browser the URL can be copied manually); the token (including refresh_token and the registered client_id) is written to `~/.mogong/mcp-auth/<first 24 hex of sha256(url)>.json` (0600); refresh automatically 30s before expiry or after a 401 and retry once
- Child process exit: pending requests are rejected and the stderr tail is recorded; a failing server only produces a warning and never blocks the session
- Tool bridge: named `mcp__<server>__<tool>` (characters outside `[A-Za-z0-9_-]` become `_`); description prefixed `[MCP <server>]`; `inputSchema` passed through verbatim; non-read-only for permissions (unless `readOnlyHint`)
- Resource bridge: when a server lists resources, a read-only tool `mcp__<server>__read_resource` is registered (`{ uri }`, available URIs listed in the description, validation requires the URI to be in the list)
- Prompt bridge: server prompts become slash commands (source `mcp`, registered via `registerDynamicCommands`; name collisions get a server prefix); arguments parse as `key=value`, and a single argument may be passed positionally; `prompts/get` output is handed to the agent as a prompt
- Lifecycle: at startup all enabled servers are connected in parallel; `close()` at session end; `mogong mcp` lists status, tools, resources and prompts
- Roadmap: MCP sampling / elicitation, real third-party OAuth service integration

```jsonc
// SSE + OAuth example
"mcpServers": {
  "remote": { "type": "sse", "url": "https://example.com/sse", "oauth": true }
}
```

### 5.8.3 Slash Commands (`src/commands/registry.ts`)

| Command                   | Description                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------ |
| `/help`                   | List built-in and custom commands                                                                |
| `/clear`                  | Clear the conversation and start a new session                                                   |
| `/compact [instructions]` | Compact context immediately (optional summary focus)                                             |
| `/model [provider/model]` | Show or switch models; `/model deepseek/deepseek-v4-pro` can cross providers                     |
| `/sessions`               | List past sessions of this directory (id, time, first-message preview)                           |
| `/resume [id]`            | Resume a session (`latest` or an id prefix) and clear the screen                                 |
| `/permissions`            | Show the current mode and effective rules (with sources)                                         |
| `/cost`                   | Cumulative token usage, estimated cost, context usage                                            |
| `/copy [n]`               | Copy the n-th last assistant reply (default 1) to the clipboard                                  |
| `/remember <text>`        | Append an entry to the project's cross-session memory (`MEMORY.md`)                              |
| `/rewind [n]`             | Rewind the session to before the n-th last user message (default 1) and persist a `rewind` entry |
| `/init`                   | Preset prompt that has the agent analyze the repo and write `MOGONG.md`                          |
| `/exit`                   | Quit                                                                                             |

**Custom commands**: `.mogong/commands/<name>.md` (project) and `~/.mogong/commands/<name>.md` (user; project wins on conflict). Optional frontmatter (`description`, `argument-hint`); the body is a prompt template where `$ARGUMENTS` is replaced by the invocation arguments, e.g.:

```markdown
---

## description: Review the current staged changes

Review the staged changes (git diff --cached), focusing on correctness, edge cases and
security. For each issue give file:line and a suggested fix.
Extra requirements: $ARGUMENTS
```

Input parsing: only text starting with `/` whose first token matches a registered command (built-in, MCP prompt, or custom) is treated as a command; anything else is a normal prompt (so paths like `/etc/hosts` are not swallowed).

**MCP prompts**: commands generated by the MCP manager have source `mcp` (lower precedence than built-ins, higher than custom commands) and are marked `（MCP）` in `/help`.

### 5.8.4 Skills

`.mogong/skills/<name>/SKILL.md` (project), `~/.mogong/skills/<name>/SKILL.md` (user) and skill dirs provided by plugins; frontmatter supports `name` / `description`; on name conflicts project > user > plugin. `loadSkillsIndex(cwd)` puts only the index (name, description, path) into the system prompt; when a task matches, the model `Read`s the body (progressive disclosure).

### 5.8.5 Plugins (`src/plugins/registry.ts`)

A plugin is a directory with a `plugin.json` manifest at `.mogong/plugins/<dir>/plugin.json` (project) or `~/.mogong/plugins/<dir>/plugin.json` (user; project wins on name conflicts). Manifest fields:

```jsonc
{
  "name": "my-plugin", // defaults to the directory name
  "version": "0.1.0",
  "description": "...",
  "enabled": true, // false = ignored
  "commands": "commands", // custom command dir (relative to the plugin dir, default commands)
  "skills": "skills", // skills dir (default skills)
  "hooks": {
    "PostToolUse": [
      /* same shape as settings.hooks */
    ]
  },
  "mcpServers": { "svc": { "command": "node", "args": ["srv.js"] } }
}
```

- A plugin's `commands/` and `skills/` feed custom commands and the Skills index (source `plugin`, lower precedence than project and user commands)
- `applyPluginSettings(settings, cwd)` merges plugin `hooks` / `mcpServers` into the effective settings (user settings come last and win; for `mcpServers` the user's entry overrides the plugin's)
- Plugins are manifest + directory conventions only: no arbitrary code execution, no separate runtime

**Plugin management (`src/plugins/install.ts`)**:

- `mogong plugin list`: lists every plugin under `~/.mogong/plugins` (including `enabled: false` entries)
- `mogong plugin search <query>`: reads a plugin index (`settings.pluginRegistry` or `MOGONG_PLUGIN_REGISTRY`; local path / `file://` / http(s) URL) and filters by name and description; index format `{ "plugins": [{ "name", "version?", "description?", "url?" | "path?" }] }`
- `mogong plugin add <spec>`: `spec` is a local directory (copied with `fs.cpSync`, skipping `.git`), a git URL (`git clone --depth 1` into a temp dir, then copied) or a registry name; installs to `~/.mogong/plugins/<plugin.json name>` and refuses to overwrite an existing plugin
- `mogong plugin remove <name>`: matches by directory name or manifest name and only deletes directories under `~/.mogong/plugins/`
- There is no hosted marketplace: the index is just a JSON file hosted by a team or community

### 5.8.6 ACP Server (`src/acp/server.ts`)

`mogong acp` serves the Agent Client Protocol to editors / IDEs as NDJSON JSON-RPC 2.0 over stdio:

- Requests: `initialize` (returns `protocolVersion: 1`, `agentCapabilities: { loadSession: true, promptCapabilities: { image: false, audio: false, embeddedContext: false } }`, `agentInfo`), `session/new` (loads settings / plugins / MCP for the cwd, resolves the model and creates an `AgentRuntime`, returns `sessionId`; merges ACP `mcpServers`), `session/load` (matches `sessionId` exactly in the project sessions directory of `<cwd>`, restores the session from disk and replays its history — user messages as `user_message_chunk`, assistant text as `agent_message_chunk` — then returns `{}`; ids only, no file paths, unknown ids yield -32602), `session/prompt` (extracts text / resource_link / resource blocks, runs `runtime.send`, returns `{ stopReason }` one of `end_turn | max_tokens | max_turn_requests | refusal | cancelled`), `session/cancel` (notification, calls `runtime.abort()`)
- Notifications: `session/update` — `agent_message_chunk` / `agent_thought_chunk` (text/thinking deltas and notices), `tool_call` (`toolCallId = tool_use id`, kind mapping: Bash→execute, Write/Edit→edit, Read/WebFetch→read, Glob/Grep/WebSearch→search), `tool_call_update` (completed / failed with a content preview and `rawOutput`), `plan` (from TodoWrite)
- Approvals: `AgentRuntime.approver` sends `session/request_permission` to the client (options `allow_once` / `allow_always` / `reject_once`) and maps the client's `outcome.selected.optionId` to approved / always / rejected; `outcome.cancelled` counts as rejected
- Client terminal proxy (`src/acp/terminal.ts`): when `initialize` declares `clientCapabilities.terminal: true`, each session's Bash tool is replaced by `createClientTerminalBashTool` — same name and input schema (`command`, `timeout`, `description`), but commands run in the client's terminal through `terminal/create` (platform shell wrapper: `/bin/bash -c <cmd>` on POSIX, `cmd /d /s /c <cmd>` on Windows; params `{ sessionId, command, args, cwd, env: [{ name, value }] with MOGONG_SESSION_ID, outputByteLimit }`), then `terminal/wait_for_exit` and `terminal/output`, releasing with `terminal/release`. On `timeout` (default 120s) or abort it sends `terminal/kill` and gives the client a 1.5s grace window to report the exit status. Output is capped at 30000 chars (middle elided) and the tool result matches local Bash (`Exit code: N` + `output:`); `run_in_background` is not supported. Without the `terminal` capability the local Bash tool is used and no `terminal/*` request is sent
- Concurrency & shutdown: input lines are dispatched without blocking (so `session/cancel` and client responses are handled while a prompt runs); after stdin ends, in-flight requests finish writing their responses before sessions and MCP connections close
- Client fs proxy (`src/acp/fs.ts`): when `initialize` declares `clientCapabilities.fs`, each session's Read / Write tools are swapped for client-backed versions (`createClientFsReadTool` / `createClientFsWriteTool`) — same names and schemas, `file_path` resolved against the session cwd to an absolute path. Read sends `fs/read_text_file { sessionId, path, line?, limit }` (limit defaults to 1500, line is the 1-based `offset`), numbers the returned content from `line` and keeps the local `line<N>\t<text>` padding / 2000-char line cap; because the client does not report the file length it appends a hint when the reply fills `limit` lines. Write sends `fs/write_text_file { sessionId, path, content }`. When both `readTextFile` and `writeTextFile` are declared, Edit is proxied as well (`createClientFsEditTool`): ACP has no edit method, so it reads the whole file over `fs/read_text_file` (no `line`/`limit`), applies the same empty / identical / uniqueness / `replace_all` checks and diff summary as local Edit locally, and writes the result back with `fs/write_text_file`. Capabilities are gated one by one (`readTextFile` / `writeTextFile`, Edit needs both); a failed client call becomes an error tool result. Files written this way land on the client's filesystem only, and if the path also exists locally the read/write is recorded in the session `FileStateTracker`, and Edit keeps the local 'read first, unchanged since read' check for such files. Glob and Grep still run locally (ACP has no search methods)

## 5.9 Session Storage (`src/session/store.ts`)

### 5.9.1 Directory Layout

```
~/.mogong/
├── settings.json               # global settings
├── MOGONG.md                   # global memory
├── commands/                   # global custom commands
└── projects/
    └── <basename>-<sha1(realpath(cwd)).slice(0,8)>/
        └── <sessionId>.jsonl   # one file per session (sessionId = timestamp + random; ACP uses sess_<12 hex>)
```

`SessionStore.create(cwd, provider, model, id?)` accepts an explicit session id (`[A-Za-z0-9_-]` only, otherwise a random id) — ACP's `session/new` uses it so the on-disk session id equals the `sessionId` exposed to the client, which lets `session/load` find the session again by id.

### 5.9.2 JSONL Entries

```ts
type SessionEntry =
  | { type: 'meta'; sessionId: string; cwd: string; provider: string; model: string; createdAt: string }
  | { type: 'message'; role: Role; content: ContentBlock[]; usage?: Usage; timestamp: string }
  | { type: 'compact'; summary: string; kept: Message[]; dropped: number; timestamp: string }
  | { type: 'rewind'; kept: Message[]; timestamp: string } // history after a /rewind
  | { type: 'usage'; usage: Usage; timestamp: string }; // usage without a message (e.g. subagents)
```

- Written synchronously with `appendFileSync`, one valid JSON per line; a crash can corrupt at most the last line (bad lines are skipped when reading)
- Creating a session writes `meta` first; every message is persisted immediately afterwards (user messages, assistant messages, tool_result messages, compact, rewind, usage)

### 5.9.3 Replay & Resume

- `loadState(file)`: scans from the start; `message` entries append to `messages`; a `compact` entry resets to `[compactedSummaryMessage(summary), ...kept]`; a `rewind` entry resets to `kept` (a `/rewind`); usage = sum of all `message.usage` and `usage` entries
- `listSessions(cwd)`: scans every `.jsonl` in the project directory, reads `meta` + the first user text as preview, newest mtime first
- `latestSession(cwd)`: the newest mtime
- Resume rebuilds the conversation history only; runtime state (todos, fileState) is not persisted
- CLI: `-c/--continue`, `-r/--resume [id]`; TUI `/resume <id>`; print mode also writes session logs and includes `session_id` in JSON output

## 5.10 UI Layer (`src/ui/`)

### 5.10.1 Ink TUI (`app.tsx` orchestration + `hooks/` + `components/`)

Layout and display conventions are in §3.3. Implementation notes:

- Source layout: `app.tsx` is orchestration only; view state lives in hooks (`useTranscriptViewport` scrolling/visible range/anchor, `useTextSelection` selection/copy/mouse, `useExpansionState` condensed/detailed expansion, `useKeybindings`), and components are split by directory: `components/messages/` per-message views + `Messages`, `components/MarkdownView.tsx`, `components/Spinner/`, `components/shell/` (live Bash preview), `components/PromptInput/` (InputBox, history search, suggestions, paste placeholder in `inputBuffer.ts`), `components/transcript/` (viewport, selection highlight, row estimation in `rows.ts`), `design-system/KeyboardShortcutHint.tsx`. `components.tsx` remains a compatibility barrel. Tools live in `tools/<Name>Tool/index.ts`, background task management in `tasks/background.ts`, and tool result renderers in `toolResults/` (`BashToolResultMessage` etc.)

- Transcript viewport: completed items are rendered in an in-app scrollable viewport (fixed height, `overflow="hidden"`, inner `marginTop` shifts by the scroll offset) instead of Ink `<Static>` scrollback; only the items intersecting the visible row range are rendered. The dynamic area below it holds the streaming assistant message / running tool / spinner, input area and status bar (row counts shared with the layout via `itemRows` / `liveRows` / `statusRows`)
- Scrolling (`ui/ink/scrollBox.ts` + `hooks/useTranscriptViewport.ts`; viewport rendering in `components/transcript/TranscriptViewport.tsx`): sticky-follow at the bottom; `PageUp`/`PageDown` (one page minus one row), mouse wheel (SGR DECSET 1002 + 1006, 3 rows per tick), `Ctrl+Home` top, `Ctrl+End` bottom; when scrolled up a hint row appears directly below the viewport — `Jump to bottom · Ctrl+End` / `回到底部 · Ctrl+End`, or `N new messages · …` when user/assistant messages arrived while scrolled up (counted on `pushItem`), and a left click on that row also jumps to bottom. Sending a message jumps back to the bottom and resumes following; `/clear` resets the scroll state
- Selection & copy (`ui/ink/selection.ts` + `hooks/useTextSelection.ts` + `components/transcript/SelectionHighlight.tsx` + `utils/clipboard.ts`): dragging with the left button over the transcript creates a selection (cell-column aware, CJK-width compatible) rendered as an inverse-video overlay positioned with absolute `marginTop`/`marginLeft` inside the clipped viewport; releasing copies the selected text and flashes `Copied N chars` / `已复制 N 字符` in the status bar for 2s; right-click copies the current selection again, or with no selection pastes the clipboard text through the same paste path as `Ctrl+V` (empty clipboard flashes a notice); `Ctrl+C` with an active selection copies it and clears the selection (instead of clearing the input / exiting), and any other key (typing, paste, …) clears the selection; the selection is mirrored in a ref so fast drags whose press/motion/release arrive in one input chunk still copy on release; a plain click or `Esc` clears the selection (single-cell click never copies); plain text lines come from `itemPlainLines()` which mirrors `ItemView` exactly (`itemRows` derives from it). Clipboard strategy: local session prefers native tools (macOS `pbcopy`, Windows `clip`, Linux `wl-copy` / `xclip` / `xsel`), tmux sessions use `tmux load-buffer -w -` (fallback `load-buffer`), otherwise OSC 52 (`ESC]52;c;<base64>ST`, DCS-passthrough wrapped inside tmux); SSH sessions skip native tools. `/copy [n]` copies the n-th last assistant reply from runtime history
- Condensed session display (`buildDisplayItems` / `summaryText`): by default (`expandAll=false`) consecutive `tool` items and thinking-only `assistant` items within a turn fold into a `summary` item (negative id `-lastWorkItemId` for stable row/plain-line cache keys), counting tools by category (Read → files read, Grep → patterns searched, Glob → directories listed, Edit/Write → files edited, Bash → shell commands, others → tools called; `status === 'error'` counts as failed). Thinking time is accumulated per phase into `assistant.thinkingMs` (started by `thinking_delta`, closed and carried over on `message` / `tool_start`) and rendered in fixed English wording (never translated). The activity line is `  <clauses joined by ", ">[ · N failed]` — not dimmed while its turn is active (`active`), dimmed after completion, failure part in red; tool/thinking items and interstitial assistant text (text followed by later tool/thinking work in the same turn) are hidden in condensed mode without breaking the summary, while the final response text stays (with thinking stripped). Left-clicking anywhere in the transcript or pressing `Ctrl+O` toggles `expandAll` between the summary view and the full detailed view (clearing row/plain-line caches); in the detailed view clicking an expandable item expands/collapses its tool output or thinking individually (anchoring the viewport top), while clicking elsewhere folds back to the condensed view. In condensed mode `LiveView` hides streaming thinking text (`showThinking={expandAll}`) while the running tool stays live below the summary; running-status spinner frames (macOS `· ✢ ✳ ✶ ✻ ✽`, Linux `· ✢ * ✶ ✻ ✽`) and the English verb list has 187 verbs, including Infusing / Julienning)
- Turn completion line (`completion` item / `completionText` / `completionVerbFor` / `formatDoneTime`): `runAgentTurn` records `turnDoneReasonRef` from the `done` event; in `finally`, when the reason is `completed` or `max_turns` and `turnStartRef` is valid, it deterministically picks a verb from `TURN_COMPLETION_VERBS` (Baked / Brewed / Churned / Cogitated / Cooked / Crunched / Sautéed / Worked) using an FNV-1a 32-bit hash of `runtime.sessionId:turnSeq` and pushes a `completion` item (`durationMs = endedAt - startedAt`, `doneAt = endedAt`); it renders as the dim line `✻ <Verb> for <duration> · done <H:MM>` (`formatElapsedSeconds` + local 24-hour `H:MM`), a non-work item kept in both condensed and detailed views after the final reply
- Background commands (`BackgroundTaskManager` in `tasks/background.ts` + `tools/BashTool/index.ts`): the Bash input adds `run_in_background` (returns `Command running in the background with ID: bash_N` immediately; `ToolResult.display = "Running in the background"` is used for the TUI preview while the model still sees the full content); background tasks are registered via `BackgroundTaskManager.register()` and `handle.finish(exitCode, output)` marks them `completed`/`failed` and notifies subscribers on process close. A foreground Bash registers a `ForegroundBash` entry; pressing `Ctrl+B` during it calls `runtime.moveForegroundBashToBackground()` → `detachForeground()` → converts the same child into a background task and resolves the tool result immediately so the model continues. LiveView shows `     (ctrl+b to run in background)` below a running Bash. The TUI subscribes to `runtime.backgroundTasks`: on completion it pushes a `background` item (`backgroundText()` renders `Background command "<description>" completed (exit code 0)` / `failed with exit code N`, a non-work item that breaks activity-line groups); when idle it automatically starts the next turn (`runAgentTurn(..., { hiddenUser: true })`, no `❯` user message) handing `[Background command ...]` plus the command and output tail to the model; when busy the notification is queued in `pendingBackgroundRef` and processed after the current turn.
- Markdown rendering (`utils/markdown.ts` + `components/MarkdownView.tsx`): a lightweight self-contained Markdown parser/layout that emits per-line styled `MdSpan`s (`MdStyle`: bold/italic/underline/dim/color). `hasMarkdownSyntax()` checks for syntax; without syntax the assistant body keeps the original `<Text>` + `wrapToLines` fast path (preserving existing tests/wrapping). Blocks: fenced code blocks (` ``` `/`~~~`, gray, hard-wrapped), headings (`#`–`######` with `#` removed; h1 bold+italic+underline, others bold), horizontal rules, aligned tables (`| a | b |` + `|---|` separator), blockquotes (`│ ` dim bar + italic, bar kept on continuation lines), unordered/ordered/task lists (`- `, `1. `, `☐`/`☑`, nested by indent, hanging indents on wrap; prefix cells excluded from break candidates), paragraphs (line breaks kept); inline bold, italic (snake_case identifiers not misread), inline code (yellow), `[text](url)` (cyan underlined, text only), images, backslash escapes, no strikethrough. `wrapMdSpans()` wraps by terminal display width (`string-width`, CJK double-width) preserving styles; `layoutMarkdown()` inserts blank lines between blocks and trims leading/trailing blanks; `MarkdownView` renders each line as nested styled `<Text>` inside `<Text wrap="truncate-end">`; `itemPlainLines()` uses `markdownPlainLines()` from the same layout for selection/copy and exact row parity; `LiveView`/`liveRows` use the Markdown layout for streaming assistant text too; `ItemView` uses `MarkdownView` when `hasMarkdownSyntax` is true
- Collapsible details & click-to-expand (`toolOutputParts` / `toolDisplayLines` / `thinkingLine` / `clickTogglesExpansion`): tool items keep the full `output` (Bash results first pass through `cleanToolOutput()`, which strips the internal format: `Exit code: 0` and `stdout:` / `stderr:` labels are hidden on success, failures keep `Exit code: N`, timeout/abort notices are preserved, and empty output becomes `(no output)`); by default only the compact `resultPreview()` is shown (max 3 lines, ≤120 chars/line, ending with `… (N lines)` when truncated) plus a dim `(ctrl+o to expand)` / `(ctrl+o 展开)` hint; assistant thinking collapses to a **single line** truncated to the terminal display width (`truncateToWidth`, never wider than `columns`) with the same hint when cut. Expansion is controlled by `expandAll` (toggled by `Ctrl+O` between condensed/detailed view, clearing per-item overrides and resetting `transcriptShowAll`), `transcriptShowAll` (toggled by `Ctrl+E` inside the detailed view between expand-all and collapsed previews, clearing overrides) and `expandOverrides` (per item id), with effective state `override ?? (expandAll ? transcriptShowAll : false)`; in the detailed view `Esc` or `q` with empty input (Transcript context `transcript:exit`) returns to the condensed view via `InputBox.onExitTranscript`. A plain left click (press/release in the same cell, no drag) on a tool item's content rows or a truncated thinking line toggles that item (`clickTogglesExpansion` hit-tests `itemPlainLines` row ranges; an expanded thinking block remains clickable across all wrapped rows), with the “Click to expand collapsed tool results” / `ctrl+o to expand` hints; a ±1-column jitter on the same row is tolerated as a click on expandable items. When expanding a single item by click while following at the bottom, the viewport top is anchored (leaving follow mode and showing the Jump-to-bottom hint) so the new content stays visible below the clicked item instead of being pushed off-screen. Expanded tools show the full trimmed output lines and expanded thinking shows the full text; `ItemView` / `itemPlainLines` / `itemRows` all take `expanded` and `columns` arguments and stay in sync, the row/plain-line caches are invalidated on change, and `/clear` resets expansion state. Tool result prefixes: first line `  ⎿  ` (two spaces after `⎿`), continuations indented 5 columns
- Keybindings (`ui/keybindings/`: `types`/`parser`/`resolver`/`validate`/`schema`/`defaultBindings`/`loadUserBindings`/`shortcutFormat`/`useShortcutDisplay` + `components/PromptInput/historySearch.ts`): follows the `keybindings.json` shape and action names, with contexts `Global / Chat / Scroll / Task / Transcript / HistorySearch / Confirmation` and built-in default bindings (Global: ctrl+c, ctrl+d, ctrl+l, ctrl+t, ctrl+o, ctrl+r, ctrl+shift+c; Chat: escape, shift+tab, meta+p, enter, up/down; Scroll: pageup/pagedown/ctrl+home/ctrl+end; Task: ctrl+b; Transcript: ctrl+e, escape, q; HistorySearch: ctrl+r, escape/tab, ctrl+c, enter). `parseKeystroke`/`parseChord` support modifier aliases (ctrl/control, alt/opt/option, shift, meta, cmd/command/super/win, esc/return/space/arrows) and space-separated multi-key chords; user config `~/.mogong/keybindings.json` (array of `{context, bindings}` blocks, values are actions or `null` to unbind) is appended after defaults with last match winning; `ctrl+c`/`ctrl+d` are reserved and cannot be rebound; unknown contexts/actions, bad chords and invalid JSON are ignored with `warnings`; `KeybindingResolver` supports chord prefixes (`chord_started`)/cancellation and `shortcut(action, context, fallback)` for display text after user overrides. Implemented actions: Shift+Tab `chat:cycleMode` calls `runtime.cyclePermissionMode()` (`nextPermissionMode` in `permissions/engine.ts`: `default → acceptEdits → plan → default`, skipping bypassPermissions), refreshes the status bar and flashes a notice; Alt+P `chat:modelPicker` opens the model picker; Ctrl+R `history:search` opens an incremental history search in InputBox (`historyMatches` case-insensitive, newest first; header `(reverse-i-search)`, actions `historySearch:next/accept/cancel/execute` for cycle/accept/restore/execute); Ctrl+T `app:toggleTodos` filters `todos` items before `buildDisplayItems`; Ctrl+L `app:redraw` writes `ESC[2J ESC[3J ESC[H` and injects a zero-width `ESC[0m` toggled by `redrawNonce` in StatusBar to force Ink to repaint the whole frame; Ctrl+Shift+C `selection:copy` copies the selection only; Ctrl+B `task:background`; `runInBackgroundHint()` shows `ctrl+b ctrl+b (twice)` inside tmux (`TMUX` env). InputBox's `useInput` is active when `active || busy` (while busy only Esc/Ctrl+C interrupt, fixing interruption during runs) and history-search/selection (`selectionActive`) states participate in Esc precedence (an active selection is cleared first, never exiting the detailed view). UI hints read custom bindings dynamically: `expandHint()` shows the configured `app:toggleTranscript` key in `(ctrl+o 展开)`/`(ctrl+o to expand)`, while `runInBackgroundHint()` / `components/design-system/KeyboardShortcutHint.tsx` render the `task:background` hint.
- Running status line (`RunningStatus`; `components/Spinner/SpinnerAnimationRow.tsx` + `SpinnerGlyph.tsx` + `verbs.ts`): while busy, a single line above the input shows an animated spinner, a rotating verb (zh: 思考中 / 酝酿中 / …; en: Thinking / Pondering / Metamorphosing / …, switching every 3s from elapsed time) and `(Ns · ↓ N tokens · thought for Ns)`: elapsed since the turn started, output tokens = accumulated `usage.outputTokens` of completed messages in this turn plus `estimateTextTokens()` of the current streaming deltas, and thinking duration measured from the first `thinking_delta` to its end (shown once ≥1s). The status bar keeps the `esc 中断` / `esc to interrupt` hint; `RUNNING_STATUS_ROWS` is included in the layout row count
- Bash tool display: `tool_start` extracts `description` / `command` and records `startedAt` (tracked per tool_use id, supporting parallel calls); when `description` is present the tool title is `● <description>` (completed items keep duration/denied suffixes), otherwise the existing `● Bash(command)` / `name(summary)` form; while running the title appends elapsed time `· 4m 19s` (shown once ≥1s; `formatElapsedSeconds` puts a space between minutes and seconds) and Bash with a description shows a multi-line command preview (`liveBashCommandLines`: first line `  ⎿  $ cmd`, continuations indented 5 columns, at most 5 lines, truncated to the column width with `… (elapsed)` appended to the last line when more lines exist or a line is too wide); completed output passes through `cleanToolOutput()` before the result preview. `itemPlainLines()` / `liveRows()` mirror this for selection/copy and layout
- Tip line (`TipLine`): a single dim rotating hint line above the input (below the running status), `提示：...` / `Tip: ...`, 5 tips switching every 15s; hidden while an approval box or model picker is shown and counted in the layout via `TIP_ROWS`
- Event → UI mapping:

| AgentEvent                      | UI behavior                                                                                                                                                    |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `text_delta` / `thinking_delta` | Append to the dynamic streaming buffer; feed the running status token estimate / thinking timer                                                                |
| `message`                       | Push the complete assistant message to the transcript, clear the streaming buffer; refresh usage; add `usage.outputTokens` to the turn total                   |
| `tool_start`                    | Dynamic area shows the running tool block (`● description` + `  ⎿ $ command` for Bash with description, otherwise `● Tool(summary)`), recorded per tool_use id |
| `tool_end`                      | Push a tool item to the transcript (same title form + duration + result preview); refresh the status bar                                                       |
| `todos`                         | Push a todo-list item to the transcript                                                                                                                        |
| `compact`                       | System notice item                                                                                                                                             |
| `notice`                        | System notice item (info / warn / error)                                                                                                                       |
| `done`                          | End the running state; the input box returns                                                                                                                   |

- Streaming throttle: `text_delta` / `thinking_delta` accumulate in a buffer and flush together about every 40ms (the `message` event carries the complete message and discards the pending buffer), avoiding a re-render per token
- Approval: the `Approver` callback pops the approval box through React state and returns a Promise; while the approval box is active the main input box has `isActive: false`
- Input: controlled atom buffer (`ui/input-buffer.ts`: `char` atoms plus `paste` atoms for collapsed pastes) with cursor; arrow keys, Backspace/Delete (deletes a whole paste placeholder at once), up/down history, Enter submits and expands paste placeholders back to their full text; `Tab` completes slash commands (single match completes, multiple matches complete the common prefix); `Ctrl+V` reads the system clipboard text (`readClipboardText`: `wl-paste` / `xclip` / `xsel` / `pbpaste` / PowerShell `Get-Clipboard`) and inserts it through the same paste path (multi-line text collapses into a placeholder), the Ctrl+V text fallback; a trailing `\` + Enter inserts a newline (multiline input); while running Esc/Ctrl+C call `runtime.abort()`
- Paste: `runTui` enables bracketed paste (DECSET 2004, restored on exit), so the terminal wraps pasted text in `ESC[200~ … ESC[201~`; multi-line or >1000-char pastes collapse to a single placeholder atom `[粘贴文本 #1 +N 行]` / `[Pasted text #1 +N lines]` (trailing newlines not counted) instead of auto-submitting; short single-line pastes insert inline; terminals without bracketed paste fall back to treating any data block containing a newline as a multi-line paste (no auto-submit), except a single-line block ending in `\r` which is fast typing + Enter (insert and submit); Ctrl+C during a paste cancels it

### 5.10.2 Headless Mode (`ui/print.ts`)

- `--output-format text`: `text_delta` streams to stdout; `tool_start`/`tool_end`/`compact`/`notice` go to stderr; exit code 0 / 1
- `--output-format json`: stdout gets `{result, session_id, usage, cost_usd?, num_turns, is_error}` once at the end
- `--output-format stream-json`: stdout gets one JSON-encoded `AgentEvent` per line (an NDJSON event stream for editors / scripts); tool and notice logs still go to stderr
- No interactive approval: the non-interactive Approver denies by default
- Prompt source: the positional argument; or, when `-p` has none, non-TTY stdin

## 5.11 CLI & Configuration

### 5.11.1 Command Line

```
mogong [options] [prompt]

  -p, --print                 headless mode (print the result and exit)
      --output-format <fmt>   text | json | stream-json (print only; stream-json = NDJSON event stream)
  -m, --model <name>          model (may be provider/model)
      --provider <name>       provider (preset name or custom profile name)
      --permission-mode <m>   default | acceptEdits | plan | bypassPermissions
      --allowedTools <list>   comma-separated allow rules, e.g. "Bash(npm test:*),Read"
      --disallowedTools <l>   comma-separated deny rules
  -c, --continue              continue the latest session in this directory
  -r, --resume [id]           resume a session (latest when omitted)
      --max-turns <n>         max turns per request
  -v, --version               version
  -h, --help                  help

Subcommands:
  mogong sessions             list past sessions of this directory
  mogong config               show effective settings, provider/model resolution and config file paths (keys redacted)
  mogong mcp                  list MCP server status, tools, resources and prompts
  mogong plugin <list|search|add|remove>  plugin management (index: pluginRegistry / MOGONG_PLUGIN_REGISTRY)
  mogong acp                  run as an ACP server (stdio JSON-RPC)
```

Language: `--help`, argument / config errors, print-mode logs and key TUI strings switch between Chinese and English via `settings.language` (`zh` default | `en`) or `MOGONG_LANG`; the catalog lives in `src/i18n.ts`, and deeper diagnostics not yet covered remain Chinese.

### 5.11.2 Configuration Layers & Merging

Load order (later overrides earlier):

1. `~/.mogong/settings.json` (global user)
2. `<cwd>/.mogong/settings.json` (project, commit to git)
3. `<cwd>/.mogong/settings.local.json` (project local, gitignored)
4. `<cwd>/.mcp.json` (only `mcpServers` is read)
5. Environment variables: `MOGONG_HOME`, `MOGONG_PROVIDER`, `MOGONG_MODEL`, `MOGONG_PERMISSION_MODE`, `MOGONG_API_KEY`, `MOGONG_LANG`, `MOGONG_PLUGIN_REGISTRY`
6. CLI flags

Merge rules: scalars are overridden; `providers.<name>` merges field by field (`headers`, `extraBody` merge by key); `permissions.{allow,deny,ask}` arrays concatenate; `hooks.<event>` arrays concatenate; `mcpServers` override by server name; `env` merges by key; `statusLine` merges field by field (`statusLine.balance` too, with `apiUrl` taken from the later file).

**Status line (`statusLine`)**: the bottom status bar is rendered by `StatusBar` by default; configuring `statusLine` swaps it for the built-in HUD or an external command.

```jsonc
"statusLine": {
  "type": "builtin",                // builtin (default) | command
  "command": "~/.mogong/status.sh", // used when type=command: state JSON on stdin, one line on stdout
  "timeout": 3,                     // command timeout in seconds (default 3s; the whole process group is killed)
  "refreshInterval": 0,             // minimum seconds between command runs (default 0 = only when state changes)
  "balance": {                      // optional: account balance in the built-in HUD
    "apiUrl": "https://api.deepseek.com/user/balance",
    "currency": "CNY",              // CNY (default) | USD
    "apiKeyEnv": "DEEPSEEK_API_KEY", // defaults to the current provider's apiKeyEnv
    "cacheSeconds": 300             // balance cache in seconds (default 300s)
  }
}
```

- `type: "builtin"`: a single-line HUD, in priority order (the tail is truncated by `StatusBar` when too wide): `✻ mogong v<version> · <provider>/<model> · <mode|notice> · esc 中断 · ctx <ratio>% · 本轮 <cost> · 缓存 <hit>% · 累计 <cost> · 余额 <amount> · <session id>` (labels follow the UI locale). No cost segments when the model has no price entry; no cache segment without input tokens; no balance segment without `balance`.
- `type: "command"`: runs the command asynchronously whenever the state changes (model / session / mode / usage / context / busy flag / session id) or `refreshInterval` expires. stdin receives the state JSON (`{version, provider, model, modelLabel, mode, notice, sessionId, busy, turn, session, context, balance}`, where `turn` / `session` are `{inputTokens, outputTokens, cacheReadTokens, cacheHitRatio, cost, currency, costText}`); stdout (multiple lines joined with ` · `) becomes the whole status line. While the first run is pending or after a failure the default status bar stays in place; failures warn once (`状态行命令失败：…`) and never clear the last successful text.
- No `statusLine`, an invalid `type` or a missing `command` keeps the default status bar and emits one warning each. The balance endpoint is cached for `cacheSeconds`; failures keep the last value and back off for 30s before retrying, warning only once.
- Implementation in `ui/statusline/`: `types.ts` (state JSON types), `payload.ts` (`buildStatusLinePayload` / `usageStats`, reusing `estimateCost` / `formatMoney` / `pricingCurrency` from `agent/cost.ts`), `builtin.ts` (HUD text), `command.ts` (`runStatusLineCommand`: `sh -c` / `cmd /c`, JSON on stdin, process-group kill on timeout), `balance.ts` (`BalanceFetcher` + `parseBalanceResponse`, compatible with `balance_infos[].{currency,total_balance}`), `controller.ts` (`StatusLineController`: mode resolution, dedupe, run coalescing, fallback and warnings). `app.tsx` calls `controller.update()` keyed by a state fingerprint and feeds `controller.render()` into `StatusBar`'s `statusText`.

The keybindings file is not part of this merge: the TUI reads `mogongHome()/keybindings.json` separately (so it honours `MOGONG_HOME`). The file holds an array of `{ context, bindings }` blocks (a single block object is also accepted); on parse failure the defaults are used and a warning is reported — see §5.10 and `ui/keybindings/loadUserBindings.ts`.

### 5.11.3 Example Configuration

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

## 5.12 Source Layout

```
mogong/
├── package.json  tsconfig.json  biome.json  .gitignore  LICENSE
├── README.md  README.cn.md
├── docs/                          design docs: index.md + 01–08 English (default); *.cn.md Chinese
├── CONTRIBUTING.md  CODE_OF_CONDUCT.md  CHANGELOG.md
├── .github/                       CI workflow (Node 20/22/24) + issue / PR templates
├── examples/                      sample settings, custom command, hooks, mock script
├── scripts/provider-smoke.ts      manual smoke test against a real endpoint (npm run smoke)
├── scripts/version.ts             derives the version from git tags: build writes dist/build-info.json, sync / check maintain package.json (npm run version:sync / version:check)
├── src/
│   ├── cli.ts                     entry: subcommands, bootstrap UI/print
│   ├── cli-args.ts                CLI argument parsing and help text
│   ├── core/
│   │   ├── types.ts               messages / content blocks / stream events / Provider interface
│   │   ├── messages.ts            message builders and serialization helpers
│   │   ├── errors.ts              ProviderError / ConfigError / abort
│   │   ├── model-label.ts         display name for a model (appends a [1m] suffix when the context window reaches 1M; display only)
│   │   └── version.ts            APP_NAME, parseTagVersion, VERSION (prefers the build-time dist/build-info.json, falls back to package.json)
│   ├── config/
│   │   ├── settings.ts            Settings types, loading, merging, resolution
│   │   └── presets.ts             built-in provider presets and aliases
│   ├── providers/
│   │   ├── index.ts               createProvider factory
│   │   ├── openai.ts              OpenAI-compatible adapter
│   │   ├── ollama.ts              Ollama native /api/chat adapter
│   │   ├── gemini.ts              Gemini generateContent adapter
│   │   ├── fetch-retry.ts         shared retrying fetch
│   │   ├── sse.ts                 SSE parser
│   │   └── mock.ts                scripted mock provider
│   ├── tools/
│   │   ├── types.ts               Tool/ToolContext/defineTool/ToolRegistry
│   │   ├── paths.ts               glob matching, directory walk, path resolution (case-insensitive on Windows)
│   │   ├── file-state.ts          read state and staleness checks
│   │   ├── BashTool/ ReadTool/ WriteTool/ EditTool/ GlobTool/ GrepTool/ TodoWriteTool/ TaskTool/ WebFetchTool/ WebSearchTool/
│   │   │                          one directory per tool (index.ts holds the definition; older flat files remain as re-export shims)
│   │   └── index.ts               builtinTools
│   ├── tasks/background.ts        background Bash task manager (BackgroundTaskManager)
│   ├── permissions/
│   │   ├── rules.ts               rule parsing and matching
│   │   └── engine.ts              PermissionEngine, modes, dangerous-command list
│   ├── hooks/runner.ts
│   ├── plugins/ registry.ts install.ts   manifest loading & merging; plugin management (list/search/add/remove)
│   ├── mcp/ client.ts http-client.ts sse-client.ts oauth.ts common.ts manager.ts
│   ├── acp/server.ts              ACP server (stdio NDJSON JSON-RPC)
│   ├── acp/terminal.ts            ACP client terminal proxy (Bash over terminal/*)
│   ├── acp/fs.ts                  ACP client fs proxy (Read/Write/Edit over fs/*)
│   ├── i18n.ts                    zh/en message catalog and locale resolution (settings.language / MOGONG_LANG)
│   ├── agent/
│   │   ├── runtime.ts             AgentRuntime, subagents
│   │   ├── loop.ts                runLoop turn state machine
│   │   ├── context.ts             system prompt, memory, token estimation, micro-compact
│   │   ├── compaction.ts          full-compact summary
│   │   ├── memory.ts              project-level cross-session memory (/remember)
│   │   └── cost.ts                price table and cost estimation
│   ├── commands/registry.ts       slash commands and custom commands
│   ├── session/store.ts
│   ├── ui/
│   │   ├── app.tsx                Ink TUI orchestration layer (event loop + state)
│   │   ├── components.tsx         compatibility barrel (re-exports components and pure functions)
│   │   ├── layout.ts              wrapLines / inputRows / wrapToLines
│   │   ├── message-format.ts      pure helpers: message summary / formatting / fold-unfold decisions
│   │   ├── types/message.ts       TranscriptItem / LiveState / ApprovalState message types
│   │   ├── components/
│   │   │   ├── messages/          AssistantTextMessage/AssistantThinkingMessage/AssistantToolUseMessage/
│   │   │   │                      TurnSummaryMessage/BackgroundNotificationMessage/TurnDurationMessage/
│   │   │   │                      UserPromptMessage/SystemMessage/TodoMessage/BannerMessage + Messages
│   │   │   ├── MarkdownView.tsx   Markdown renderer
│   │   │   ├── PromptInput/       PromptInput(InputBox), PromptInputFooter, HistorySearchInput, PromptInputFooterSuggestions, inputBuffer/inputPaste, historySearch, usePromptInputBuffer/useInputHistory/useHistorySearch/usePromptSuggestions/usePromptPaste/usePromptInputPlaceholder
│   │   │   ├── Spinner/           SpinnerGlyph, SpinnerAnimationRow, verbs
│   │   │   ├── shell/             running Bash command preview (bashLive, BashCommandPreview)
│   │   │   ├── transcript/        TranscriptViewport, SelectionHighlight, rows height estimation
│   │   │   ├── LiveView.tsx ApprovalPrompt.tsx ModelPicker.tsx StatusBar.tsx TipLine.tsx JumpToBottomHint.tsx
│   │   ├── hooks/                 useTranscriptViewport, useTextSelection, useCopyOnSelect, useExpansionState, useKeybindings, useVirtualScroll (shim, re-exports useTranscriptViewport)
│   │   ├── ink/                   scrollBox (scroll layout + overscan + SGR mouse parsing), selection (selection state machine), components/ScrollBox.tsx
│   │   ├── keybindings/           types, parser, resolver, validate, schema, defaultBindings, loadUserBindings, shortcutFormat, useShortcutDisplay
│   │   ├── history-search.ts      shim, re-exports components/PromptInput/historySearch
│   │   ├── input-buffer.ts scroll.ts selection.ts  shims, re-exporting components/PromptInput/inputBuffer, ink/scrollBox, ink/selection
│   │   ├── toolResults/           ToolResultMessage, BashToolResultMessage, GenericToolResultMessage, ToolResultLines
│   │   ├── design-system/         KeyboardShortcutHint
│   │   └── print.ts               headless runner
│   └── utils/ diff.ts frontmatter.ts clipboard.ts markdown.ts  line-level diff; frontmatter parsing; clipboard (native / tmux / OSC 52); Markdown parsed into styled spans
├── scripts/ provider-smoke.ts demo-cast.ts  real-endpoint smoke; generate an asciinema .cast demo
└── tests/                         vitest suites (unit + MockProvider integration + MCP / SSE / OAuth fixtures + CLI smoke)
```

## 5.13 Test Strategy (vitest)

| Layer       | What is tested                                                                                                                                   | How                                        |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------ |
| Unit        | Permission rule parsing/matching, decision order, modes                                                                                          | Plain function assertions                  |
| Unit        | Settings layer merging, provider/model resolution, preset merging                                                                                | Temp dirs + fake env                       |
| Unit        | SSE parsing (multi-line data, CRLF, comments, UTF-8 across chunks, no trailing blank line)                                                       | Constructed `ReadableStream`               |
| Unit        | OpenAI-compatible adapter: request body mapping, fragmented tool_calls assembly, reasoning field, usage, invalid JSON, retries & error mapping   | Fake `fetchFn` returning SSE streams       |
| Unit        | Tools: Read/Write/Edit (uniqueness, read-before-edit, staleness), Glob/Grep, Bash (timeout, non-zero exit, output truncation)                    | Temp working directory                     |
| Unit        | Memory loading & `@import`, token estimation (Chinese/English), micro/full compact                                                               | Temp dirs + MockProvider                   |
| Unit        | SessionStore: append, replay, compact reset, per-directory isolation, listing                                                                    | Temp `MOGONG_HOME`                         |
| Integration | **MockProvider drives the full loop**: scripted tool_use → real tools write files → final text; event sequence, session JSONL, usage             | AgentRuntime + auto-approving Approver     |
| Integration | Permission denial, hook blocking (exit 2), abort (interrupted results appended), `maxTurns`, compaction trigger                                  | Same as above                              |
| Integration | Subagent Task (explore read-only, returns report)                                                                                                | MockProvider script                        |
| Integration | MCP client: fixture stdio server tools/list, tools/call, failure isolation                                                                       | Child process                              |
| Integration | Parallel read-only scheduling: multiple read-only tools in one message run concurrently, results back-filled in order; writes stay serial        | Custom sleep tools + `runAgentLoop`        |
| Unit        | Native adapters: Ollama `/api/chat` (NDJSON) and Gemini `generateContent` (SSE) request mapping and stream parsing                               | Fake `fetchFn`                             |
| Integration | Built-in slash commands, custom commands, plugin commands, SessionStart/Stop hooks, Skills index, `/remember`, `/rewind`                         | Temp dirs + MockProvider                   |
| Integration | MCP Streamable HTTP: session header, JSON and SSE responses, close DELETE, resources / prompts, failure isolation                                | Local HTTP server fixture                  |
| Integration | MCP legacy SSE: endpoint handshake, tool / resource / prompt calls                                                                               | Local HTTP server fixture (long-lived SSE) |
| Integration | MCP OAuth: metadata discovery, dynamic registration, PKCE check, 401 refresh retry, persisted token reuse                                        | Local mock OAuth + MCP server              |
| Integration | WebSearch: Tavily / Brave / custom endpoint requests and parsing, missing-key error                                                              | Fake `fetchFn`                             |
| Integration | Plugin install: local dir / registry install, list, remove and path checks                                                                       | Temp directories                           |
| Integration | ACP server: initialize, session/new, session/load (restore + history replay), session/prompt, approval handshake, tool_call updates, error codes, client terminal proxy (terminal/* calls, timeout → kill), client fs proxy (fs/read_text_file, fs/write_text_file, Edit read-modify-write, per-capability gating) | PassThrough streams + MockProvider         |
| Unit        | i18n: locale resolution precedence, zh/en switching and parameter substitution                                                                   | Plain function assertions                  |
| Smoke       | CLI `-p` with the mock provider (text/json/stream-json output, exit codes), `mcp` / `plugin` / `acp` subcommands, English help and config errors | Child process running dist/cli.js          |

Principle: no test touches the network or needs a real API key; `MOGONG_HOME` points to a temp directory for isolation.

---
