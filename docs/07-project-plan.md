# 7. Project Plan

> Mogong design docs · Part 7 of 7 · v0.3.0 (2027-01-01) · [中文](07-project-plan.cn.md) · [Back to index](index.md) · Section numbers run continuously across all docs (§7.x)

## 7.1 Milestones

| Phase | Scope | Acceptance criteria | Status |
|---|---|---|---|
| **M0 Skeleton** | core types, config/settings/presets, providers (sse / openai-compatible / mock), `createProvider` | Fake-fetch unit tests pass; `resolveModelConfig` tests pass | ✅ Done (2026-12-30) |
| **M1 Kernel** | 9 built-in tools (10 once M4 added `WebSearch`), permission engine & rules, hooks, agent loop, session store, context/compaction, cost | MockProvider end-to-end tests: real tool file writes, event sequences, JSONL replay, compaction, abort, hook blocking | ✅ Done (2026-12-30) |
| **M2 Usable** | AgentRuntime, slash commands (built-in + custom), CLI (flags/subcommands), print mode, Ink TUI | `mogong -p` works with mock (text/json); TUI smoke test passes | ✅ Done (2026-12-30) |
| **M3 Extensions** | MCP (stdio), Task subagents, `mogong mcp/config/sessions`, `/init`, `/cost` | MCP fixture and subagent integration tests pass | ✅ Done (2026-12-30) |
| **M4 Polish** | Parallel read-only tool scheduling, Skills, native adapters (Ollama native / Gemini), persistent memory, session rewind, plugin packs & plugin CLI, MCP (Streamable HTTP / legacy SSE / OAuth / resources / prompts), WebSearch, ACP server, stream-json, i18n, Biome, Windows compatibility & CI, demo cast; ACP advanced capabilities (terminal / remote fs), MCP sampling / elicitation, hosted plugin marketplace, real third-party OAuth integration, GIF rendering later | New tests green, lint/typecheck/build pass, docs synced | ✅ Core done (2026-12-30); the follow-ups above not done (on 2027-01-01: ACP `session/load`, the ACP client terminal proxy and the ACP client fs proxy) |

> **Current progress (2027-01-01)**: v0.3.0 is released. M0–M3 are complete and the M4 core is done (parallel read-only tools, Skills, Ollama native / Gemini adapters, cross-session project memory `/remember`, session rewind `/rewind`, plugin packs and `mogong plugin`, MCP Streamable HTTP / legacy SSE / OAuth / resources / prompts, `WebSearch`, the `mogong acp` ACP server, `--output-format stream-json`, TUI 40ms throttling / Tab completion / multiline input, zh/en i18n); the v0.2.0 TUI overhaul is described in [Product Architecture §3.3](03-product-architecture.md) and [Technical Architecture §5.10](05-technical-architecture.md) (collapsed summaries with expandable detail, in-app scroll viewport, `Ctrl+B` background Bash, Markdown rendering, customizable keybindings in `~/.mogong/keybindings.json`, mouse selection and copy). v0.2.0 builds and runs. `npm run lint` (Biome), `npm run typecheck` and `npm run build` pass; `npm test` runs 31 test files / 339 tests all green (no network, no real API keys); `mogong -p` (text / json / stream-json) and the Ink TUI (pty-driven) both pass end-to-end smoke tests with the mock provider. English-default docs (`README.md`, `docs/*.md`) and their Chinese editions (`README.cn.md`, `docs/*.cn.md`) are in place, plus the provider compatibility doc `docs/providers.md` / `docs/providers.cn.md`. Repository scaffolding (CONTRIBUTING, CODE_OF_CONDUCT, CHANGELOG, CI workflow with `windows-latest`, issue/PR templates, examples, the `npm run smoke` / `demo:cast` scripts) and package.json release metadata are in place; real-provider smoke tests passed for DeepSeek `deepseek-chat` / `deepseek-reasoner` (text streaming, tool call, CLI end-to-end Write→Bash); npm publish remains for the maintainers. v0.3.0 adds the configurable TUI status line `statusLine` (built-in HUD / external command / balance polling), currency- and cache-aware cost estimates, ACP `session/load`, the ACP client terminal proxy (Bash over `terminal/*`) and the ACP client fs proxy (Read / Write / Edit over `fs/*`).

## 7.2 Work Breakdown (WBS)

| Work package | Deliverables | Depends on | Estimate (person-days) |
|---|---|---|---|
| WP1 Core & config | `core/*`, `config/settings.ts`, `config/presets.ts` | — | 0.5 (done) |
| WP2 Provider | `providers/sse.ts` `openai.ts` `mock.ts` `index.ts` + unit tests | WP1 | 0.5 |
| WP3 Tools | `tools/*` (10 tools + shared path/glob/file-state) + unit tests | WP1 | 1.0 |
| WP4 Permissions & hooks | `permissions/*`, `hooks/runner.ts` + unit tests | WP1 | 0.5 |
| WP5 Session | `session/store.ts` + unit tests | WP1 | 0.3 |
| WP6 Agent kernel | `agent/context.ts` `compaction.ts` `loop.ts` `cost.ts` + MockProvider integration tests | WP2–WP5 | 1.0 |
| WP7 Runtime & commands | `agent/runtime.ts`, `commands/registry.ts` | WP6 | 0.5 |
| WP8 CLI & output | `cli.ts`, `ui/print.ts`, smoke tests | WP7 | 0.5 |
| WP9 TUI | `ui/app.tsx` `components.tsx` | WP7 | 1.0 |
| WP10 MCP & subagents | `mcp/client.ts` `http-client.ts` `sse-client.ts` `oauth.ts` `manager.ts`, `Task` subagents, `mogong mcp` | WP6 | 0.7 |
| WP11 Docs & release | README, example configs, LICENSE, CI, CHANGELOG | all | 0.3 |
| WP12 M4 extensions | Native adapters, parallel read-only tools, Skills, project memory, rewind, plugin packs & `mogong plugin`, `WebSearch`, ACP server, i18n, Biome, Windows CI, `scripts/demo-cast.ts` | WP1–WP11 | 3.0 (done) |

Total ≈ 6.8 person-days (excluding M4 and community maintenance); ≈ 9.8 person-days including M4 (WP12).

## 7.3 Release Plan

| Version | Content | Milestone |
|---|---|---|
| **v0.1.0** (MVP) | Core loop + 10 built-in tools + permissions + hooks + MCP + subagents + compaction + sessions + TUI + `-p` text/json + built-in commands + custom commands + `/init` | M0–M3 |
| v0.2.0 | M4: TUI polish (throttling, completion, multiline input, collapsed summaries with expandable detail, in-app scroll viewport, `Ctrl+B` background Bash, Markdown rendering, customizable keybindings, mouse selection and paste), gemini preset, native adapters (Ollama native / Gemini), parallel read-only tools, Skills, persistent memory, rewind, MCP Streamable HTTP / legacy SSE / OAuth / resources / prompts, plugin packs & `mogong plugin`, WebSearch, ACP server, stream-json, i18n, Biome, Windows compatibility & CI | M4 |
| v0.3.0 (2027-01-01) | Configurable TUI status line (`statusLine`: built-in HUD / external command / balance polling), currency- and cache-aware cost estimates, ACP `session/load`, ACP client terminal proxy, ACP client fs proxy (Read / Write / Edit) | M4 follow-ups (ACP part) |
| v0.4.0 (planned) | MCP sampling / elicitation, hosted plugin marketplace, real third-party OAuth integration, GIF rendering & screenshots, English copy for deeper diagnostics | M4 follow-ups |
| v1.0.0 | Stable config/event/plugin APIs; compatibility promise takes effect | — |

Artifacts: npm package `mogong`; releases and CHANGELOG in GitHub repository `SagoraAI/mogong`.

## 7.4 Release & Community Collaboration

- Repository setup: MIT-NC LICENSE, Chinese README + English README, CONTRIBUTING, CODE_OF_CONDUCT, issue/PR templates
- CI (GitHub Actions): Node 20/22/24 matrix running `typecheck`, `test`, `build`
- Good first issues: new vendor preset templates, TUI copy/colors, more mock script scenarios, documentation translation
- Contribution flow: provider presets/adapters, custom command templates, hook examples collected in an `examples/` directory
- Versioning: semantic versioning; session format and config fields remain backward compatible

## 7.5 Risks & Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| OpenAI-compatible layers differ in fields/behavior | Tool calls fail, usage missing, HTTP 400 on some models | Profile switches + tolerant parsing + local estimation + contract tests; work around misbehaving endpoints with config first |
| Reasoning models reject `temperature` and others | HTTP 400 | `temperature` sent only when explicitly configured; `extraBody` unlocks vendor-specific parameters |
| Overstated context windows / imprecise compaction timing | Context-overflow errors | Conservative estimation; `contextWindow` can be lowered manually; compaction failure never crashes |
| Ink long-output / high-frequency redraw performance | UI lag | In-app scroll viewport (no longer using `<Static>` to write terminal scrollback, see [Technical Architecture §5.10](05-technical-architecture.md)); streaming deltas are coalesced at 40ms; completed turns fold into a single-line summary with detail expanded on demand |
| Permission bypass | Data damage | Default ask + hard denial + realpath + security tests; `bypassPermissions` explicit and visible |
| Abnormal / duplicate tool call ids | History pairing failures | Missing ids filled automatically; every tool_use is guaranteed a matching tool_result (including on abort) |
| Limited solo-maintainer time | Slow progress | Clear docs and extension points lower the bar; solidify M0–M3 before adding features |

## 7.6 Roadmap (after M4)

Done:

- ✅ Native protocol adapters: Gemini `generateContent`, Ollama native `/api/chat`
- ✅ Parallel tool scheduling: read-only / `concurrencySafe` tools in one assistant message run concurrently; writes stay serial
- ✅ Skills (progressive disclosure) and plugin packs (commands / skills / hooks / mcpServers) + `mogong plugin` install / search / remove
- ✅ Cross-session project memory (`/remember` → project `MEMORY.md`) and rewind (`/rewind`)
- ✅ MCP: Streamable HTTP, legacy SSE, OAuth 2.1, resources / prompts bridge
- ✅ `WebSearch` tool (Tavily / Brave / custom endpoint)
- ✅ ACP server (`mogong acp`: initialize / session/new / session/load / session/prompt / session/update / request_permission / cancel) with the client terminal proxy (Bash over `terminal/*`) and client fs proxy (Read / Write / Edit over `fs/*`)
- ✅ Configurable TUI status line `statusLine` (built-in HUD / external command / balance polling) and currency- / cache-aware cost estimates
- ✅ `--output-format stream-json` event stream (consumable by scripts / editors)
- ✅ Engineering: Biome lint/format, zh/en i18n (core strings), Windows-compatible implementations and CI `windows-latest`, `npm run demo:cast` for a cast demo

To do:

- MCP sampling / elicitation, real third-party OAuth service integration
- Hosted plugin marketplace (today the index is a JSON file hosted by a team or community)
- GIF / screenshots: `scripts/demo-cast.ts` produces a `.cast`; converting to GIF needs asciinema / agg
- Windows real verification result (awaiting the first GitHub Actions run)
- English copy for deeper tool / validation diagnostics (i18n currently covers CLI, config errors and key TUI strings)

---
