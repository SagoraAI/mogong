# 6. Design Planning

> Mogong design docs · Part 6 of 7 · v0.3.0 (2027-01-01) · [中文](06-design-planning.cn.md) · [Back to index](index.md) · Section numbers run continuously across all docs (§6.x)

## 6.1 Key Design Decisions (ADR Summary)

| # | Decision | Alternatives considered | Why | Cost |
|---|---|---|---|---|
| D1 | Normalized internal message model & event stream | Pass vendor message formats through | Upper layers decouple from the protocol; new adapters don't touch the core | One mapping layer to maintain and test |
| D2 | OpenAI-compatible protocol first | Native adapter per vendor / aggregator SDK | Covers almost every vendor and local runtime; zero SDK dependency; config-driven | Must handle vendor field differences (profile switches + tolerant parsing) |
| D3 | Event-driven Runtime; the UI is only a consumer | Loop embedded in the TUI | TUI / print / future IDE share one core | Event types need stable design |
| D4 | Pure permission engine + injectable Approver | Calling `confirm()` inside tools | Logic is unit-testable; headless can swap policy; approval separated from decision | One more abstraction layer |
| D5 | Append-only JSONL session log (compaction is an event too) | SQLite / overwrite-in-place | Zero dependencies, human-readable, crash-safe, easy resume and compaction replay | Files grow with the session; listing scans the directory |
| D6 | Single zod schema source (`defineTool`) | Hand-written JSON Schema + hand-written validation | Tool definition / validation / summary stay consistent | Depends on zod |
| D7 | Two-level compaction: micro (clear old tool_result) → full (LLM summary) | Summary only / truncation only | Cheap cleanup runs first, avoiding frequent paid summaries | Two code paths to maintain |
| D8 | No Anthropic adapter | Support the Anthropic protocol | Project positioning: vendor-neutral, not bound to Claude | Cannot talk to Anthropic directly; but also carries no compatibility baggage for it |
| D9 | Native `fetch` + hand-written SSE | Use the `openai` SDK | Control over retries, tolerance and request body; supports any compatible endpoint and custom headers | ~100 lines of parser code plus tests |
| D10 | Runtime dependencies only ink / react / zod (since v0.2.0 these are ink / react / zod / `string-width` / `wrap-ansi` — five packages, the last two used for CJK-aware wrapping) | Add commander, chalk, globby, … | Small install, easy audit, low supply-chain risk | A little self-implementation (arg parsing, glob, colors from Ink) |
| D11 | Subagents have isolated context and return only their final text | Share the main conversation context | Avoids context blow-up; enables parallelism later; concise results | Subagents can't see main-session details, so the prompt must be self-contained |
| D12 | TUI uses a `<Static>` area + dynamic area — **superseded as of v0.2.0**: the TUI now uses an in-app scroll viewport (`ink/components/ScrollBox.tsx` + the `virtualItemRange` virtual render window) and folds each turn's work into a single-line summary with detail expanded on demand, see [Technical Architecture §5.10](05-technical-architecture.md); the trade-off is that native terminal scrollback no longer contains the transcript and PgUp/PgDn scroll in-app | Full redraw | Long sessions stay responsive; history goes into terminal scrollback naturally | Streaming content is "frozen" only when complete |
| D13 | Hand-written argument parsing and subcommands | commander / yargs | Few flags; zero dependencies | Option parsing tests must be maintained by hand |
| D14 | Plugins are directories with a declarative `plugin.json` manifest | npm packages / JS runtime loading | Zero dependencies, auditable, language-agnostic; plugins extend commands / Skills / hooks / MCP config only | Cannot define custom tools in code; capabilities bounded by manifest fields |
| D15 | ACP server over stdio NDJSON JSON-RPC reusing AgentRuntime | A dedicated IDE plugin/protocol | Shares one event stream with TUI / print; approvals map to `session/request_permission`; `session/load` persists the session under the id the client knows and replays history | 2027-01-01: terminal and fs client proxies now implemented (Read / Write / Edit over `fs/*`; Glob / Grep still local) |
| D16 | MCP OAuth uses standard discovery + PKCE + a local token directory | Requiring users to paste tokens | No extra state beyond the client registration/token cache; transparent refresh; manual URL copy works without a browser | Verified only against a mock OAuth server; no real third-party service integration test yet |

## 6.2 UX Conventions

- **Color semantics**: success/allow green; error/deny red; warning yellow; user input cyan; secondary info (thinking, previews, paths) dim; assistant body default color
- **Symbols**: `❯` user; `●` tool call; `◐` running; `⎿` result preview; `✻` thinking / spinner; `☐ ◐ ☑` todos; `✻ mogong` version mark
- **Copy**: UI and prompts default to Chinese; error messages follow a three-part shape — **what happened → likely cause → what to do next** (e.g. "Missing API key: DEEPSEEK_API_KEY not found. Export it in your terminal, or set providers.deepseek.apiKeyEnv in settings.json.")
- **Approval box**: one title line (tool name + summary), one reason line, one options line; no default focus — an explicit keypress is required so a stray Enter cannot approve
- **Result previews**: max 3 lines, ≤120 chars each, blank lines dropped; error results show the first line in red and keep the preview
- **Key bindings**: Enter submits; Esc/Ctrl+C interrupts (clears input / exits when idle); Ctrl+D exits; ↑/↓ history; ←/→ cursor; Backspace/Delete deletes

## 6.3 Extension Conventions

**Adding a model service (config only)**: under `settings.providers.<name>` set `baseUrl`, `apiKeyEnv`, `model`, `contextWindow` (optional `headers`, `extraBody`, `streamUsage`, `maxTokensField`).

**Adding a native protocol (Provider adapter)**:
1. Add a file in `src/providers/` implementing the `Provider` interface (`id`, `defaultModel`, `stream()`)
2. `stream()` must: emit exactly one `done` (with the complete `Message`), map errors to `ProviderError`, and respect `signal`
3. Register the new `type` in `createProvider` in `src/providers/index.ts`
4. Add unit tests with a fake transport in `tests/`

**Adding a tool**:
1. Add a file in `src/tools/` using `defineTool({...})`
2. Declare `readOnly` (whether it is auto-allowed by default), `formatSummary` (UI/approval summary), `getResource` (rule matching), `getPaths` (cwd boundary)
3. Output must be truncated to a limit; return errors as `{ isError: true }` instead of throwing (throws are caught too, but read worse)
4. Export it in `builtinTools` in `src/tools/index.ts` and add tests

**Adding a built-in slash command**: add a `{name, description, handler}` entry in `src/commands/registry.ts`; the handler returns `{output?, action?}`, and `action` supports `prompt` (expanded text handed to the agent) / `clear` / `exit`.

**Adding a custom command**: write frontmatter `description` and a body (with `$ARGUMENTS` placeholder) in `.mogong/commands/<name>.md`.

**Hook contract**: configure `{matcher?, hooks: [{type:'command', command, timeout?}]}`; the command reads JSON from stdin; exit code 0/2/other semantics are in §5.8.1; hooks must not depend on interactive input.

**Adding a plugin**: put `plugin.json` (`name`, `version`, `commands`, `skills`, `hooks`, `mcpServers`, `enabled`) in `~/.mogong/plugins/<name>/` or `.mogong/plugins/<name>/`; paths inside the manifest resolve relative to the plugin directory; a project plugin overrides a same-named user plugin.

**Adding a Skill**: write frontmatter (`name`, `description`) and a body in `.mogong/skills/<name>/SKILL.md` (or `~/.mogong/skills/`); only name/description go into the system prompt, the body is read on demand by the model.

**Project long-term memory**: `/remember <text>` appends to `~/.mogong/projects/<key>/MEMORY.md`; unlike `MOGONG.md` (team conventions committed to git), it is personal cross-session memory.

**MCP resources / prompts**: when a server returns `resources/list`, a read-only `mcp__<server>__read_resource` tool is bridged automatically; `prompts/list` entries are registered as slash commands (arguments as `key=value`; a single argument may be positional).

**ACP clients**: `mogong acp` serves NDJSON JSON-RPC 2.0 over stdio; AgentEvents map to `session/update` (agent_message_chunk / agent_thought_chunk / tool_call / tool_call_update / plan), approvals go through `session/request_permission`.

**Web search**: `settings.webSearch` (`provider: tavily | brave | custom`, `endpoint`, `apiKeyEnv`, `maxResults`); when omitted, `TAVILY_API_KEY` / `BRAVE_API_KEY` are auto-detected.

**Language**: `settings.language` (`zh` default / `en`) or `MOGONG_LANG`; new UI strings go through `t()` in `src/i18n.ts`, keeping both Chinese and English entries.

**Compatibility promise**: config fields are only added, never removed (unknown fields ignored); event types are only added, never change meaning; `Provider` interface changes follow semver major versions.

## 6.4 Security Design (Defense in Depth)

```
Model output (untrusted)
  L1 Input validation: zod schema + rawArguments check (invalid JSON never executed)
  L2 Lifecycle hooks: PreToolUse can block (team policy)
  L3 Permission engine: hard deny → deny → ask → allow → boundary → mode default
  L4 User approval: a human makes the final call (default answer to side effects is "no")
  L5 Execution: realpath boundary, process-group isolation, timeouts, output truncation
  L6 Data: no keys in logs; config redaction; sessions stay local
```

- Deny always beats allow (deny > allow)
- `bypassPermissions` must be enabled explicitly and is always shown in the status bar
- Security cases run before release: dangerous commands, path traversal (`../`, absolute paths, symlinks), `.git` writes, key redaction

## 6.5 Compatibility & Evolution Design

- OpenAI-compatible endpoint quirks are contained in the adapter + profile switches, never leaked into upper layers (see §4.4)
- When a new endpoint misbehaves, prefer `headers` / `extraBody` / `streamUsage` / `maxTokensField`; when code must change, add a contract test
- Config migration: renamed fields keep reading the old name with a notice for at least one minor version
- Session JSONL entries carry a `type` discriminant; new entry types don't break older readers (unknown types are skipped)

---
