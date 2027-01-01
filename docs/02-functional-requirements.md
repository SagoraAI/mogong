# 2. Functional Requirements

> Mogong design docs · Part 2 of 7 · v0.2.0 (2027-01-01) · [中文](02-functional-requirements.cn.md) · [Back to index](index.md) · Section numbers run continuously across all docs (§2.x)

Priority: **P0** = required for v0.1; **P1** = best effort for v0.1 / v0.2; **P2** = roadmap.

## 2.1 Feature Map

```
Mogong
├─ Interaction & chat     streaming · thinking display · input editing · interrupt · status bar · todos
├─ Model access          Provider abstraction · OpenAI-compatible adapter · Ollama/Gemini native adapters · presets · profiles · /model · retries
├─ Tools                 Read Write Edit Bash Glob Grep TodoWrite Task WebFetch WebSearch · MCP tools & resources
├─ Permissions & safety  modes · allow/deny/ask rules · approval · hard denial · path boundary · read-before-edit
├─ Context & memory      system prompt · MOGONG.md/AGENTS.md/CLAUDE.md · cross-session memory (/remember) · @import · compaction · /cost · /init
├─ Extensions            Hooks · MCP (stdio/SSE/HTTP, OAuth) · subagents · slash commands · custom commands · Skills · plugins
├─ Sessions              JSONL persistence · list · resume · compaction replay · /rewind
├─ Headless & automation -p text/json/stream-json · stdin · exit codes
└─ Config & diagnostics  layered settings · env vars · CLI flags · config/sessions/mcp/plugin/acp · zh/en i18n
```

## 2.2 Requirements

### 2.2.1 Interaction & Chat

| ID | Requirement | Priority | Acceptance criteria |
|---|---|---|---|
| FR-1.1 | Interactive multi-turn TUI session | P0 | Launches into the TUI; input runs immediately; multiple turns; history scrollable |
| FR-1.2 | Stream text and thinking | P0 | `text_delta` rendered incrementally; `thinking_delta` shown dimmed; completed messages move to the static history area |
| FR-1.3 | Input editing | P0 | Character insertion, cursor left/right, backspace/delete, up/down history, paste, Tab completion for slash commands, trailing `\` + Enter inserts a newline; input disabled while running |
| FR-1.4 | Interrupt & exit | P0 | Esc / Ctrl+C while running aborts generation and tools; idle Ctrl+C clears input, on empty input exits; Ctrl+D exits on empty input |
| FR-1.5 | Tool call visualization | P0 | Shows tool name + summary, running state, done/failed/denied state, duration, result preview (max 3 lines) |
| FR-1.6 | Todo list display | P1 | After `TodoWrite`, a `☐ / ◐ / ☑` list enters the history area |
| FR-1.7 | Status bar | P1 | Shows model · provider · permission mode · token totals · context usage % · session id · spinner |
| FR-1.8 | Welcome banner & /help | P1 | Startup shows version, model, cwd and quick tips; `/help` lists all commands |

### 2.2.2 Model Access

| ID | Requirement | Priority | Acceptance criteria |
|---|---|---|---|
| FR-2.1 | Provider abstraction + OpenAI-compatible adapter | P0 | Streaming text, thinking, tool calls (fragmented arguments assembled), tool results, usage, finish_reason mapping; tolerant SSE parsing |
| FR-2.2 | Built-in presets & aliases | P0 | 11 presets: deepseek, qwen (dashscope), zhipu (glm/bigmodel), kimi (moonshot), minimax, siliconflow, openrouter, openai, gemini, ollama, mock |
| FR-2.3 | Custom provider profiles | P0 | Supports baseUrl, apiKey, apiKeyEnv, model, models, contextWindow, maxTokens, temperature, streamUsage, maxTokensField, headers, extraBody |
| FR-2.4 | Provider/model resolution | P0 | CLI > env > settings > profile default; auto-detection from env; actionable setup guidance when missing |
| FR-2.5 | Switch model in session | P1 | `/model` to view; `/model <name>` or `/model <provider>/<model>` to hot-switch |
| FR-2.6 | Ollama local models | P0 | `type: ollama` uses the `/v1` compatible endpoint, no key required |
| FR-2.7 | Mock Provider | P0 | Scripted text/thinking/tool calls; repeats the last turn when the script is exhausted; for tests and demos |
| FR-2.8 | Retries & error messages | P0 | Auto-retry up to 2 times on 429/408/409/5xx/network errors honoring `retry-after`; readable messages for 401/404/429; no retry mid-stream |
| FR-2.9 | Usage estimation fallback | P1 | Local estimation fills in when the provider omits usage; `cacheReadTokens` shown when available |
| FR-2.10 | Vendor parameter pass-through | P1 | `extraBody` can override/add any request field (e.g. `enable_thinking`, `reasoning_effort`) |
| FR-2.11 | Native protocol adapters | P1 | `type: "ollama-native"` (Ollama native `/api/chat`, NDJSON stream) and `type: "gemini"` (Gemini `streamGenerateContent`, SSE, `x-goog-api-key` auth); the `gemini` preset is included |

### 2.2.3 Tools

| ID | Requirement | Priority | Acceptance criteria |
|---|---|---|---|
| FR-3.1 | `Read` | P0 | Line-numbered output (`%6d\t`); offset/limit; lines > 2000 chars truncated; clear errors for binary/directory/missing; records read state |
| FR-3.2 | `Write` | P0 | Creates parent directories; reports created/overwritten and size; updates read state |
| FR-3.3 | `Edit` | P0 | Exact replacement; error if not read first; error if the file changed externally after reading; error on non-unique match (unless `replace_all`); returns diff preview |
| FR-3.4 | `Bash` | P0 | Runs via bash -c in cwd; own process group; timeout (default 120s / max 600s) and abort kill the whole group; stdout/stderr each truncated at 30k chars; non-zero exit marks error |
| FR-3.5 | `Glob` | P0 | `*` `**` `?` `{a,b}` matching; skips ignored dirs; newest mtime first; max 200 results |
| FR-3.6 | `Grep` | P0 | Regex search; content / files_with_matches / count modes; ignore_case; optional glob filter; skips binary files |
| FR-3.7 | `TodoWrite` | P0 | Updates session todos and emits a `todos` event; no approval needed |
| FR-3.8 | `Task` subagents | P0 | `general-purpose` and `explore` types; isolated context; returns final report; usage folded into the main session |
| FR-3.9 | `WebFetch` | P0 | http(s) only; HTML to plain text; max 50k chars; timeout protection |
| FR-3.13 | `WebSearch` | P1 | Search via Tavily / Brave / custom endpoint (`settings.webSearch` or auto-detected `TAVILY_API_KEY` / `BRAVE_API_KEY`); returns title, URL, snippet; up to 10 results; read-only and concurrency-safe |
| FR-3.10 | MCP tool bridge | P0 | Named `mcp__<server>__<tool>`; JSON Schema passed through verbatim; text content concatenated |
| FR-3.11 | Input validation & error results | P0 | Every tool call is validated first; invalid JSON arguments (`rawArguments`) and validation failures return an `is_error` result without executing; unknown tools return an error listing available tools |
| FR-3.12 | Parallel read-only tools | P1 | When one assistant message contains several tool calls and each tool exists, is `readOnly` and `concurrencySafe`, validates, and passes permission check as allow, they run concurrently; events and results replay in original order; writes and approval-requiring calls stay serial |

### 2.2.4 Permissions & Safety

| ID | Requirement | Priority | Acceptance criteria |
|---|---|---|---|
| FR-4.1 | Four permission modes | P0 | `default` / `acceptEdits` / `plan` / `bypassPermissions` behave per the §5.6 decision order |
| FR-4.2 | Rule syntax & sources | P0 | `Tool` / `Tool(spec)`; `Bash(xxx:*)` prefix; path globs for file tools; MCP glob & prefix; allow/deny/ask plus source tags |
| FR-4.3 | Approval interaction | P0 | `y`/Enter allows once; `a` always allows for this session; `n`/Esc denies with an optional reason passed back to the model |
| FR-4.4 | Non-interactive default deny | P0 | In print mode any ask not covered by a rule is denied, explaining how to allow it |
| FR-4.5 | Hard denial rules | P0 | Dangerous Bash (rm -rf / or ~, mkfs, block-device writes, shutdown/reboot, fork bomb), writes to `.git/`, writes to `~/.mogong/` are always denied |
| FR-4.6 | Working-directory boundary | P0 | File operations whose real path escapes cwd escalate to ask (explicit allow rules can permit them) |
| FR-4.7 | Read-before-edit & stale check | P1 | Files not read with Read cannot be edited; if mtime changed, Edit says "read again" |
| FR-4.8 | Session rules & inspection | P1 | "Always allow" adds a session rule to the engine; `/permissions` shows the mode and all rules |

### 2.2.5 Context & Memory

| ID | Requirement | Priority | Acceptance criteria |
|---|---|---|---|
| FR-5.1 | System prompt assembly | P0 | Includes role, environment (cwd/platform/date/model/provider), behavior guidelines, tool conventions, permission notes, memory files |
| FR-5.2 | Layered memory loading | P0 | Global `~/.mogong/MOGONG.md` → each ancestor directory down to cwd, taking the first of `MOGONG.md` → `AGENTS.md` → `CLAUDE.md` |
| FR-5.3 | `@import` expansion | P1 | `@relative` / `@~/...` outside code fences are inlined recursively; depth limit 5; cycle protection; 60k chars total cap |
| FR-5.4 | CJK-aware token estimation | P0 | CJK ≈ 1.0 token/char, others ≈ 0.27 token/char; includes message overhead and tool definitions; unit-tested |
| FR-5.5 | micro-compact | P1 | Keeps the most recent 4 messages; older `tool_result`s > 1500 chars are replaced by a placeholder note |
| FR-5.6 | Auto full compact | P0 | Triggers above 80% of the window; LLM summary + recent tail kept (≤ min(15% window, 20000 tokens)); failure warns without crashing |
| FR-5.7 | Compaction persistence & `/compact` | P0 | Appends `compact{summary, kept, dropped}` log entries; replay starts from the last compact entry; `/compact [instructions]` triggers manually |
| FR-5.8 | `/cost` | P1 | Shows cumulative input/output tokens, estimated cost (known models), context usage % |
| FR-5.9 | `/init` | P1 | Preset prompt has the agent analyze the repo and generate `MOGONG.md` |
| FR-5.10 | Cross-session project memory | P1 | `~/.mogong/projects/<key>/MEMORY.md` stores long-term project memory; `/remember <text>` appends; loaded into the system prompt at startup (separate from session logs) |

### 2.2.6 Extensions

| ID | Requirement | Priority | Acceptance criteria |
|---|---|---|---|
| FR-6.1 | Hooks | P0 | PreToolUse / PostToolUse / UserPromptSubmit / SessionStart / Stop; regex matcher; exit 0/2/other semantics; JSON `decision`/`additionalContext`; default timeout 60s |
| FR-6.2 | MCP stdio client | P0 | initialize handshake, tools/list pagination, tools/call, ping; a failing server only warns; child processes cleaned up on exit |
| FR-6.3 | Subagents | P0 | `Task` tool; `explore` read-only tool set; `general-purpose` all tools except Task; depth limit 2; 30-turn limit; main session message log untouched |
| FR-6.4 | Built-in slash commands | P0 | `/help /clear /compact /model /sessions /resume /permissions /cost /init /exit` |
| FR-6.5 | Custom slash commands | P1 | `.mogong/commands/<name>.md` and `~/.mogong/commands/<name>.md`; frontmatter description; `$ARGUMENTS` expansion; project overrides user |
| FR-6.6 | Skills progressive disclosure | P1 | name/description index of `.mogong/skills/<name>/SKILL.md` (plus `~/.mogong/skills/` and plugin dirs) placed in the system prompt; bodies read on demand |
| FR-6.7 | MCP transports (Streamable HTTP / legacy SSE) | P1 | `type: "http"`: POST JSON-RPC, responses as JSON or SSE, `Mcp-Session-Id` sessions, DELETE on close; `type: "sse"`: GET event stream awaiting an `endpoint` event, then POST messages whose responses arrive as SSE `message` events |
| FR-6.8 | Plugin packs & plugin management | P1 | `~/.mogong/plugins/<name>/plugin.json` and `.mogong/plugins/<name>/plugin.json` declare commands / skills / hooks / mcpServers (project overrides user by name, `enabled: false` skips); `mogong plugin list/search/add/remove` supports local dirs, git URLs, and a registry index (`pluginRegistry` or `MOGONG_PLUGIN_REGISTRY`) |
| FR-6.9 | MCP OAuth 2.1 | P1 | `oauth: true` or an options object on `http` / `sse` transports: resource metadata discovery (RFC 9728) → authorization server metadata (RFC 8414) → dynamic client registration → PKCE authorization code + local callback → token stored under `~/.mogong/mcp-auth/` with `refresh_token` refresh; on 401 refresh and retry once |
| FR-6.10 | MCP resources / prompts | P1 | `resources/list` + `resources/read` bridged as read-only tool `mcp__<server>__read_resource`; `prompts/list` + `prompts/get` registered as slash commands (`key=value` arguments, single argument may be positional) |

### 2.2.7 Sessions

| ID | Requirement | Priority | Acceptance criteria |
|---|---|---|---|
| FR-7.1 | JSONL persistence | P0 | `~/.mogong/projects/<basename>-<hash>/<sessionId>.jsonl`; four entry types `meta/message/compact/usage`; written immediately |
| FR-7.2 | Resume sessions | P0 | `-c/--continue` resumes the latest; `-r/--resume [id]` by id or latest; TUI `/resume [id]` (id prefix or `latest`) |
| FR-7.3 | Session list | P1 | `mogong sessions` and `/sessions` show id, time, model, first-message preview, newest first |
| FR-7.4 | Compaction replay | P0 | On load, `compact` entries apply: history = summary message + kept tail |
| FR-7.5 | Per-project isolation | P0 | Sessions of different cwds are invisible to each other; project key derived from a hash of the realpath |
| FR-7.6 | In-session rewind | P1 | `/rewind [n]` truncates back to before the n-th previous user message (default 1) and appends a `rewind` record to the session log so resume stays consistent |

### 2.2.8 Headless & Automation

| ID | Requirement | Priority | Acceptance criteria |
|---|---|---|---|
| FR-8.1 | `-p/--print` text output | P0 | Answer streams to stdout; tool/compaction/notice logs go to stderr; exit code 0 success / 1 error |
| FR-8.2 | JSON output | P0 | `--output-format json` prints `{result, session_id, usage, cost_usd?, num_turns, is_error}` to stdout at the end |
| FR-8.3 | Stdin prompt | P1 | With `-p` and no positional prompt and stdin not a TTY, stdin is read as the prompt |
| FR-8.4 | Consistent session persistence | P0 | Print mode also writes session logs; JSON output carries `session_id` so `--resume` works |
| FR-8.5 | Streaming event output | P1 | `--output-format stream-json` prints AgentEvents (text_delta / thinking_delta / tool_use / done / compact, …) line by line as NDJSON for scripts and IDEs |
| FR-8.6 | ACP server | P1 | `mogong acp`: stdio NDJSON JSON-RPC 2.0 supporting `initialize` / `session/new` / `session/load` (restore a session from disk and replay its history) / `session/prompt` / `session/cancel`; events map to `session/update` (agent_message_chunk / agent_thought_chunk / tool_call / tool_call_update / plan); approvals go through `session/request_permission` to the client (allow_once / allow_always / reject); file tools operate locally in the session cwd |

### 2.2.9 Configuration & Diagnostics

| ID | Requirement | Priority | Acceptance criteria |
|---|---|---|---|
| FR-9.1 | Layered settings merge | P0 | Global → project → project local → `.mcp.json` → env vars → CLI; merge rules per §5.11 |
| FR-9.2 | Environment variables | P0 | `MOGONG_HOME`, `MOGONG_PROVIDER`, `MOGONG_MODEL`, `MOGONG_PERMISSION_MODE`, `MOGONG_API_KEY`, `MOGONG_LANG`, `MOGONG_PLUGIN_REGISTRY` |
| FR-9.3 | CLI flags | P0 | `-p`, `--output-format`, `-m/--model`, `--provider`, `--permission-mode`, `--allowedTools`, `--disallowedTools`, `-c`, `-r`, `--max-turns`, `-v`, `-h` |
| FR-9.4 | `mogong config` | P1 | Shows effective settings, provider/model resolution and config file paths; keys redacted |
| FR-9.5 | `mogong sessions` / `mogong mcp` | P1 | Session list; MCP server connection status, tools, resources and prompts |
| FR-9.6 | Project `.mcp.json` | P1 | `mcpServers` from the project-root `.mcp.json` is merged automatically |
| FR-9.7 | UI language (i18n) | P1 | `settings.language` (zh default / en) or `MOGONG_LANG`: CLI `--help`, argument/config errors, print-mode logs and key TUI strings switch between Chinese and English |

## 2.3 Typical User Scenarios

1. **First run**: `export DEEPSEEK_API_KEY=... && mogong` → deepseek preset and default model auto-detected → start chatting
2. **Daily task**: ask Mogong to fix type errors → it locates files with Grep/Read → edits with Edit → runs tests with Bash (approval per rules) → reports back
3. **Read-only exploration**: `--permission-mode plan` lets the agent analyze and propose without making any changes
4. **Automation / CI**: `mogong -p "summarize recent changes" --output-format json --allowedTools "Bash(git diff:*)"`, parse the JSON in a script
5. **Resume**: `mogong -c` or `/resume ab12cd` continues yesterday's session
6. **Local model**: configure an ollama profile in `settings.json`, then `mogong --provider ollama --model qwen3-coder:30b`
7. **Team conventions**: allow/deny rules and a PostToolUse lint hook in `.mogong/settings.json`; `.mogong/commands/review.md` as a team custom command

---
