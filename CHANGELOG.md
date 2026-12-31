# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **TUI running status line & Bash display**: while busy a live line above the input shows an animated spinner, rotating verbs every 3s (zh/en), elapsed time, output-token estimate (`↓ N tokens`: completed messages' `usage.outputTokens` + CJK-aware estimate of streaming deltas) and `thought for Ns` / `思考 Ns` for the thinking phase (≥1s); Bash calls with a `description` use it as the tool title (`● description`) and show a `  ⎿ $ command` preview while running; status bar busy hint is now just `esc 中断` / `esc to interrupt`
- **TUI copy support**: drag with the left mouse button over the transcript to select text (inverse-video highlight, CJK-width aware); releasing copies it to the clipboard (native `pbcopy`/`clip`/`wl-copy`/`xclip`/`xsel`, tmux paste buffer, or OSC 52 fallback; SSH skips native tools) and flashes `Copied N chars` / `已复制 N 字符` in the status bar; plain click or `Esc` clears the selection; `/copy [n]` copies the n-th last assistant reply; mouse reporting now uses DECSET 1002 (drag events)
- **TUI scroll viewport & Jump to bottom**: completed items render in an in-app sticky scroll viewport (fixed height + clipped windowed rendering) instead of terminal scrollback; `PageUp`/`PageDown`, mouse wheel (SGR DECSET 1000+1006), `Ctrl+Home`/`Ctrl+End` scroll the transcript; while scrolled up a hint row shows `Jump to bottom · Ctrl+End` / `回到底部 · Ctrl+End` (or `N new messages · …` when messages arrived; left click jumps too); sending a message or `Ctrl+End` returns to the bottom and resumes following
- **TUI paste support**: the TUI enables bracketed paste (DECSET 2004, restored on exit); pasted multi-line or long text collapses into a single placeholder atom (`[粘贴文本 #1 +N 行]` / `[Pasted text #1 +N lines]`) instead of auto-submitting, is deleted as a whole with Backspace, and expands to the full text on submit; short single-line pastes insert inline; terminals without bracketed paste fall back to collapsing newline-containing data blocks; Ctrl+C cancels an in-progress paste
- **DeepSeek preset model update**: the `deepseek` preset's default model is now `deepseek-flash` and its `/model` candidates are `['deepseek-flash', 'deepseek-v4-pro']`, matching the models the DeepSeek API exposes (`deepseek-chat` is still accepted server-side as an alias)
- **`default` model alias**: `--model default`, `MOGONG_MODEL=default`, `settings.model: "default"`, `providers.<name>.model: "default"` and `/model default` mean “use the default model” (like Claude Code's `model: "default"`): the alias is skipped at each level and falls back to the provider preset's default model, never sent to the endpoint literally; the `/model` picker lists a `default (<resolved>)` entry when the provider has a default model; when the alias is in effect, the TUI banner, status bar and `/model` output show `default (<resolved model>)` (e.g. `deepseek/default (deepseek-flash)`) and `mogong config` exposes `resolved.modelAlias`
- **Parallel read-only tools**: multiple `readOnly` + `concurrencySafe` tool calls in one assistant message (existing, validated, and permission-allowed) run concurrently; events and results replay in original order; writes and approval-requiring calls stay serial
- **Native protocol adapters**: `ollama-native` (Ollama `/api/chat`, NDJSON) and `gemini` (Gemini `streamGenerateContent`, SSE, `x-goog-api-key`) with a built-in `gemini` preset (11 presets total) and a shared `fetchWithRetry` helper
- **Skills**: `.mogong/skills/<name>/SKILL.md` (plus `~/.mogong/skills/` and plugin dirs; frontmatter `name`/`description`) indexed in the system prompt, bodies read on demand
- **Cross-session project memory**: `~/.mogong/projects/<key>/MEMORY.md` loaded into the system prompt; `/remember <text>` appends to it
- **Session rewind**: `/rewind [n]` truncates back to before the n-th previous user message and appends a `rewind` record to the session log so `--resume` stays consistent
- **Plugin packs**: `~/.mogong/plugins/<name>/plugin.json` and `.mogong/plugins/<name>/plugin.json` declare `commands` / `skills` / `hooks` / `mcpServers`; project plugins override user plugins by name; `enabled: false` skips; plugin settings are merged into CLI config resolution
- **MCP Streamable HTTP transport**: `type: "http"` + `url`, JSON or SSE responses, `Mcp-Session-Id` session handling, `DELETE` on close
- **Streaming event output**: `--output-format stream-json` prints `AgentEvent` records as NDJSON
- **TUI**: startup banner with a marionette mascot logo, bottom-pinned bordered input box, slash-command suggestion menu when typing `/` (↑/↓ navigate, Tab complete, Enter run, Esc dismiss), interactive `/model` picker (↑/↓ select, Enter confirm, Esc cancel), `exit` to quit, `[1m]` context suffix in model display labels, 40ms delta throttling, Tab completion for slash commands, trailing `\` + Enter multiline input
- **ACP server**: `mogong acp` speaks NDJSON JSON-RPC 2.0 over stdio (`initialize`, `session/new`, `session/prompt`, `session/cancel`); AgentEvents map to `session/update` (`agent_message_chunk`, `agent_thought_chunk`, `tool_call`, `tool_call_update`, `plan`) and approvals use `session/request_permission`
- **MCP legacy SSE transport**: `type: "sse"` + `url` — `endpoint` handshake, JSON-RPC over POST, responses matched from the SSE `message` stream
- **MCP resources & prompts**: `resources/list` + `resources/read` bridged as the read-only `mcp__<server>__read_resource` tool; `prompts/list` + `prompts/get` registered as slash commands (`key=value` arguments)
- **MCP OAuth 2.1**: `oauth: true` or an options object on `http` / `sse` transports — resource metadata discovery, authorization-server metadata, dynamic client registration, PKCE authorization code with local callback, tokens stored under `~/.mogong/mcp-auth/`, refresh on expiry/401 with one retry
- **`WebSearch` tool**: Tavily, Brave, or a custom endpoint (`settings.webSearch`, `TAVILY_API_KEY`, `BRAVE_API_KEY`); read-only and concurrency-safe
- **Plugin CLI**: `mogong plugin list|search|add|remove` with local dirs, git URLs, and a JSON registry index (`pluginRegistry` / `MOGONG_PLUGIN_REGISTRY`); `mogong mcp` now lists resources and prompts too
- **i18n**: `settings.language` / `MOGONG_LANG` (`zh` default, `en`) covering `--help`, argument/config errors, print-mode logs and key TUI strings (`src/i18n.ts`)
- **Biome**: `biome.json`, `npm run lint`, `npm run format`; `prepublishOnly` runs typecheck + lint + tests
- **Windows compatibility & CI**: `cmd.exe /d /s /c` + `taskkill /T /F` for Bash, `cmd.exe` for hooks, case-insensitive path checks, Windows recursive-delete hard denial, POSIX-only tests guarded, and a `windows-latest` job in CI
- **Demo cast**: `npm run demo:cast` writes an asciinema v2 `.cast` file from a mock session (no recording tools required to produce it)
- **Docs & tests**: `docs/providers.md` / `docs/providers.cn.md` provider compatibility guide; suite grew to 157 cases in 19 files (parallel scheduling, native adapters, MCP HTTP/SSE/OAuth, WebSearch, plugin install, ACP, i18n, commands, stream-json)

### Fixed

- Auto-compaction summary usage is now counted in turn totals, `/cost`, and session usage records (`compact` events carry `usage`)

## [0.1.0] - 2026-12-30

First public MVP: a vendor-neutral, protocol-first coding agent for the terminal.

### Added

- **Agent core**: normalized message model (`text` / `thinking` / `tool_use` / `tool_result`), `StreamEvent`, `Provider` interface, turn state machine, abort handling, `AgentRuntime`
- **Multi-provider layer**: OpenAI-compatible adapter on native `fetch` + hand-written SSE parser (fragmented `tool_calls` assembly, `reasoning_content`/`reasoning`, usage, retries with `retry-after`, readable HTTP errors, tolerant parsing of `rawArguments`); scripted `mock` provider for tests and offline demos
- **Built-in presets**: `deepseek`, `qwen` (`dashscope`), `zhipu` (`glm`/`bigmodel`), `kimi` (`moonshot`), `minimax`, `siliconflow`, `openrouter`, `openai`, `ollama`, `mock` — plus arbitrary custom profiles (`baseUrl`, `apiKeyEnv`, `extraBody`, `headers`, `streamUsage`, `maxTokensField`, …)
- **Tools**: `Read`, `Write`, `Edit` (read-before-edit, uniqueness and staleness checks), `Bash` (process group, timeout, output caps), `Glob`, `Grep`, `TodoWrite`, `Task` (subagents: `general-purpose` / `explore`), `WebFetch`; MCP stdio tools bridged as `mcp__<server>__<tool>`
- **Permissions**: `default` / `acceptEdits` / `plan` / `bypassPermissions`, `allow` / `deny` / `ask` rules (`Bash(git status:*)`, `Edit(src/**)`, `mcp__server__*`), built-in hard denials, cwd/realpath boundary checks, interactive approval box with session "always allow"
- **Context & memory**: system prompt assembly, layered memory files (`MOGONG.md` / `AGENTS.md` / `CLAUDE.md`) with `@import` expansion, CJK-aware token estimation, micro-compact + LLM-summary auto compaction, `/compact`, `/cost`
- **Extensions**: hooks (`PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `SessionStart`, `Stop`), MCP stdio client with failure isolation, subagents, built-in slash commands, custom `.mogong/commands/*.md` commands
- **Sessions**: append-only JSONL logs under `~/.mogong/projects/<name>-<hash>/`, `-c/--continue`, `-r/--resume [id]`, compaction replay, `mogong sessions`
- **UI**: Ink TUI (static history + dynamic area, approval box, status bar, todos) and headless `-p` mode with `text` / `json` output and stdin prompts
- **CLI**: `mogong [options] [prompt]`, subcommands `sessions`, `config` (keys redacted), `mcp`; layered settings (`~/.mogong/settings.json` → `.mogong/settings.json` → `settings.local.json` → `.mcp.json` → env → flags)
- **Docs**: bilingual design documentation — English by default (`README.md`, `docs/*.md`) and Chinese editions (`README.cn.md`, `docs/*.cn.md`), index and glossary; MIT-NC license
- **Tests**: 107 vitest cases in 9 files (unit, MockProvider end-to-end, MCP fixture, CLI smoke); offline and key-free

[Unreleased]: https://github.com/SagoraAI/mogong/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/SagoraAI/mogong/releases/tag/v0.1.0
