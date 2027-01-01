# 4. Technical Requirements

> Mogong design docs · Part 4 of 7 · v0.3.0 (2027-01-01) · [中文](04-technical-requirements.cn.md) · [Back to index](index.md) · Section numbers run continuously across all docs (§4.x)

## 4.1 Runtime Environment & Constraints

- **Runtime**: Node.js ≥ 20 (developed on Node 26); pure ESM (`"type": "module"`); TypeScript strict mode compiled to `dist/`
- **Platforms**: Linux / macOS; Windows has compatible implementations (cmd.exe / taskkill, etc.) verified by CI `windows-latest`, with POSIX-only tests skipped on Windows; WSL also works
- **Distribution**: npm package `mogong`, `bin.mogong → dist/cli.js`, only `dist/` is published; `npm i -g mogong` and go
- **Hard constraints**:
  - No Anthropic API adapter, no `@anthropic-ai/sdk`
  - No model vendor SDKs of any kind; the OpenAI-compatible protocol uses native `fetch` + hand-written SSE parsing
  - Runtime dependencies only five packages: `ink`, `react`, `zod`, `string-width`, `wrap-ansi` (dev: `typescript`, `tsx`, `vitest`, type packages)
  - No native compilation or extra binaries required

## 4.2 Non-Functional Requirements

| Category | Requirement |
|---|---|
| **Performance** | CLI cold start to interactive < 1s (excluding network); incremental streaming adds < 50ms to first token; dynamic-area redraw does not grow linearly with history length (static history is never redrawn); tool output is capped to protect context and rendering |
| **Reliability** | Provider errors, tool errors and hook errors never crash the process (become `notice` / `is_error`); a crash can corrupt at most the last line of a session log (bad lines are skipped on read); history stays protocol-valid after abort; retries only apply to requests that have not started streaming output |
| **Security** | Side-effecting tools need confirmation by default; hard-denial rules cannot be overridden by ordinary rules; file writes are checked against cwd with realpath; API keys come only from env/config, are redacted by `mogong config`, and never appear in session logs or error messages |
| **Privacy** | No network requests other than to the configured model endpoint, WebFetch / WebSearch targets, MCP servers and OAuth authorization servers; no telemetry; sessions stored locally only |
| **Compatibility** | Tolerant of OpenAI-compatible endpoint field differences (see §4.4); unknown config fields are ignored (forward compatible); Linux / macOS / Windows (CI) / WSL |
| **Maintainability** | Strict module boundaries (one-way dependency direction); core types centralized in `core/`; one responsibility per source file; no circular dependencies |
| **Testability** | All tests run without network access or real API keys; `MOGONG_HOME` redirects to a temp dir for full isolation; MockProvider and injectable `fetchFn` enable end-to-end tests |
| **Observability** | Unified `AgentEvent` stream with `notice` levels; usage / cost accounting; `mogong config` shows resolution results |
| **Extensibility** | New model protocol = a new `Provider` implementation registered as a `type`; new tool = one `defineTool` file added to `builtinTools`; new command = one built-in object or one `.md` file |

## 4.3 Dependency Constraints

| Dependency | Purpose | Constraint |
|---|---|---|
| `ink` + `react` | TUI rendering | Imported only by the UI layer; the print path does not load them (dynamic import on demand) |
| `zod` | Tool input schemas & validation | Used only by the tool layer; `z.toJSONSchema` generates model-visible schema |
| `string-width` + `wrap-ansi` | terminal display width and width-aware wrapping (CJK wide chars, Markdown rendering, transcript row-height estimation) | Used only by the UI/layout layer; no dependency bloat |
| Node built-ins | `fs`, `path`, `child_process`, `crypto`, `os`, etc. | No third-party replacements |

## 4.4 OpenAI-Compatible Endpoint Compatibility Matrix

| Difference | What endpoints do | Our strategy |
|---|---|---|
| Reasoning field | `reasoning_content` (DeepSeek/Qwen etc.) or `reasoning` | Both are recognized as `thinking` |
| `delta.content` | string / null / `{text}` array | All three forms supported |
| usage reporting | present / absent / partial fields | `stream_options.include_usage` can be turned off; local estimation as fallback; cache hits read from `prompt_tokens_details.cached_tokens` or `prompt_cache_hit_tokens` |
| Output limit field | `max_tokens` or `max_completion_tokens` | `maxTokensField` switch, default `max_tokens` |
| Tool arguments | streamed `arguments` fragments, whole objects, missing id, repeated name | Accumulated by index; duplicate names de-duplicated; missing id filled with `call_<n>`; invalid JSON kept in `rawArguments` and never executed |
| Rejected parameters | Some reasoning models reject `temperature` or empty `tools` | `temperature` sent only when explicitly configured; `tools` omitted when there are none |
| Vendor-specific parameters | `enable_thinking`, `reasoning_effort`, `thinking`, … | `extraBody` merged into the request body |
| `finish_reason` | `stop` / `tool_calls` / `length` / `content_filter` / missing | Mapped to internal `StopReason`; `stop` with tool calls is treated as `tool_use` |
| Authentication | Bearer key / keyless local endpoint / custom headers | `apiKey`, `apiKeyEnv`, `MOGONG_API_KEY`; extra `headers`; localhost needs no key |

## 4.5 Security Requirements (Threats & Mitigations)

| Threat | Mitigation |
|---|---|
| Prompt injection tricking the model into dangerous commands or out-of-bounds writes | Model output is untrusted input: tool schema validation → permission engine → dangerous-command hard denial → realpath boundary check → user approval |
| Path traversal (`..`, absolute paths, symlinks) | Resolve with `realpath` and compare against cwd; beyond cwd escalates to ask; writes to `.git/` and `~/.mogong/` are denied outright |
| Reading sensitive files | Reading paths outside cwd requires approval (unless explicitly allowed by a rule) |
| Shell injection | The Bash tool exists to run shell commands and is governed by the permission model; model arguments are never interpolated into shell calls of other tools (hooks receive JSON on stdin) |
| Malicious MCP server | MCP tool calls go through the same permissions and hooks; tool results are treated as untrusted text; startup failures are isolated |
| Key leakage | Keys come only from env/config; never written to session logs; redacted by `config`; error messages never contain request headers |
| Destructive mistakes | `default` asks by default; `plan` is read-only; `bypassPermissions` must be enabled explicitly and stays visible in the status bar |

---
