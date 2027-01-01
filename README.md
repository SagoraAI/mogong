[中文](README.cn.md) | **English**

# Mogong (墨工)

> A vendor-neutral, protocol-first coding agent for the terminal — one loop, every compatible model.

Node.js ≥ 20 · TypeScript · MIT-NC (non-commercial) · Status: **v0.2.0 released**

## Overview

**Mogong (墨工)** is an AI coding agent that runs in your terminal: it reads and edits code, runs commands, searches your codebase, calls MCP tools, and spawns subagents — with a permission system that asks for your confirmation before anything has side effects.

It belongs to the [SagoraAI community](https://github.com/SagoraAI) and is not tied to any model vendor. It does **not** integrate the Anthropic (Claude) API — models are accessed primarily through the **OpenAI-compatible protocol**: DeepSeek, Qwen (通义千问), Zhipu GLM, Kimi, MiniMax, SiliconFlow, OpenRouter, OpenAI, local Ollama models, and any custom compatible endpoint; two native protocol adapters (**Ollama native** and **Gemini**) are also built in.

Highlights:

- **Model freedom**: switching models is a config change (provider profile); one CLI for every OpenAI-compatible endpoint
- **Presets out of the box**: DeepSeek / Qwen / GLM / Kimi / MiniMax / SiliconFlow / OpenRouter / OpenAI / Gemini / Ollama — most work by exporting a single API key env var; any OpenAI-compatible endpoint can be added via config
- **Complete agent capabilities**: tool loop with parallel read-only tools, permission approvals, memory files and cross-session memory, hooks, MCP (stdio / SSE / Streamable HTTP with OAuth / resources / prompts), subagents, Skills and plugins, WebSearch, an ACP server, context compaction, session resume and `/rewind`
- **Bilingual and CJK-aware**: English and Chinese docs, switchable interface language (Chinese default; English via `language` / `MOGONG_LANG`), CJK-aware token estimation
- **Lightweight and auditable**: only five packages at runtime (`ink`, `react`, `zod`, `string-width`, `wrap-ansi`); no vendor SDKs, no telemetry, BYOK

## Quick Start

**Requirements**: Node.js ≥ 20; Linux / macOS (Windows has cmd.exe-compatible implementations and CI coverage; WSL also works).

### 1. Install

Build from source (the npm package is not published yet):

```bash
git clone https://github.com/SagoraAI/mogong.git
cd mogong
npm install
npm run build
npm link            # makes the `mogong` command globally available
```

Once published on npm: `npm install -g mogong`.

### 2. Configure a model API key

Export the API key env var of any built-in preset — provider and default model are auto-detected:

| Preset | API key env var | Default model |
|---|---|---|
| `deepseek` | `DEEPSEEK_API_KEY` | `deepseek-flash` |
| `qwen` (`dashscope`) | `DASHSCOPE_API_KEY` | `qwen-plus` |
| `zhipu` (`glm`) | `ZHIPUAI_API_KEY` | `glm-4.6` |
| `kimi` (`moonshot`) | `MOONSHOT_API_KEY` | `kimi-k2-turbo-preview` |
| `minimax` | `MINIMAX_API_KEY` | `MiniMax-M2` |
| `siliconflow` | `SILICONFLOW_API_KEY` | `deepseek-ai/DeepSeek-V3` |
| `openrouter` | `OPENROUTER_API_KEY` | set manually |
| `openai` | `OPENAI_API_KEY` | set manually |
| `gemini` | `GEMINI_API_KEY` | `gemini-2.5-pro` |
| `ollama` | — (local, no key) | set manually, e.g. `qwen3-coder:30b` |

```bash
export DEEPSEEK_API_KEY=sk-...
```

`mock` is a scripted fake provider for tests and offline demos. Any other OpenAI-compatible endpoint can be added under `providers` in `~/.mogong/settings.json` (or `.mogong/settings.json` in a project) — see [Provider Compatibility](docs/providers.md) and [Technical Architecture · CLI & Configuration](docs/05-technical-architecture.md).

Web search: export `TAVILY_API_KEY` or `BRAVE_API_KEY` (or configure `webSearch` in `settings.json`) and the model can use the built-in `WebSearch` tool. Check the resolved config with `mogong config`.

Status line: configure `statusLine` in `settings.json` to replace the TUI's bottom status bar — `{ "type": "builtin", "balance": { "apiUrl": "https://api.deepseek.com/user/balance" } }` uses the built-in HUD (turn cost / cache hit / session total / account balance), while `{ "type": "command", "command": "./examples/statusline/statusline.sh" }` pipes the state JSON to an external command on stdin and uses its stdout as the status line. See [Technical Architecture · Configuration](docs/05-technical-architecture.md) and `examples/settings.example.json`.

### 3. Run

```bash
mogong                                        # interactive TUI
mogong "add unit tests for utils"              # start with an initial prompt
mogong -p "fix the type errors in src/a.ts"    # headless mode (scripts / CI)
mogong -p "summarize my changes" --output-format json --allowedTools "Bash(git diff:*)"
mogong -p "summarize my changes" --output-format stream-json   # NDJSON event stream for scripts / IDEs
mogong --provider ollama --model qwen3-coder:30b
mogong -c                                      # continue the latest session
mogong plugin list                             # plugin management (list / search / add / remove)
mogong acp                                     # run as an ACP server for editors / IDEs
```

In interactive mode: Enter sends, a trailing `\` + Enter inserts a newline, Tab completes slash commands; Esc / Ctrl+C interrupts; when approval is needed `y` allows once, `a` always allows for this session, `n` denies; `/help` lists all commands (`/compact`, `/model`, `/sessions`, `/resume`, `/permissions`, `/cost`, `/copy`, `/remember`, `/rewind`, `/init`, `/clear`, `/exit`).

TUI interactions: completed tool calls and thinking within a turn fold into a single summary line — click anywhere in the transcript or press `Ctrl+O` to expand the detailed view (in the detailed view `Ctrl+E` toggles expand-all ↔ collapsed previews and `Esc` / `q` exits); `Shift+Tab` cycles permission modes, `Alt+P` opens the model picker, `Ctrl+R` incremental history search, `Ctrl+T` shows/hides todos, `Ctrl+L` clears and redraws the screen, `Ctrl+B` moves the running foreground Bash command to the background; `PgUp` / `PgDn`, mouse wheel and `Ctrl+Home` / `Ctrl+End` scroll the transcript viewport; mouse drag selects and copies, right-click copies or pastes, `Ctrl+V` pastes the clipboard (multi-line text collapses to a placeholder); assistant replies render as Markdown. Keybindings are customizable in `~/.mogong/keybindings.json`.

Permission modes (`--permission-mode`): `default` (ask before side effects) · `acceptEdits` (auto-allow file edits) · `plan` (read-only) · `bypassPermissions` (allow everything except hard denials).

UI and error messages switch between Chinese and English: set `"language": "en"` in `settings.json` or `export MOGONG_LANG=en` before running (Chinese by default).

### Try it without an API key

The `mock` provider replays a scripted conversation, so you can see the TUI and tools work offline:

```bash
mkdir -p /tmp/mogong-demo/.mogong
cat > /tmp/mogong-demo/.mogong/settings.json <<'EOF'
{ "provider": "mock", "providers": { "mock": { "type": "mock", "script": [{ "text": "Hello from Mogong." }] } } }
EOF
cd /tmp/mogong-demo && mogong -p "say hi"
```

### Troubleshooting

- `未配置模型 provider` (no usable provider): export a preset key env var, or set `provider` in `settings.json`
- `缺少 API Key` / HTTP 401: the key is missing or wrong — check the env var name for that preset
- HTTP 404: check `baseUrl` and the model name; HTTP 429: rate limited (automatic retries already applied)
- HTTP 400 / context-length errors: lower `contextWindow` in the provider profile, or run `/compact`

## Documentation

Full design docs: **[docs/index.md](docs/index.md)** (English, default) · [中文文档](docs/index.cn.md)

They cover: Project Vision, Functional Requirements, Product Architecture, Technical Requirements, Technical Architecture, Design Planning, Project Plan, and Glossary.

## Development

```bash
npm run dev         # run src/cli.ts directly with tsx
npm run lint        # Biome lint + format check
npm run typecheck
npm test            # 31 vitest test files; no network or real API keys needed
npm run build
npm run demo:cast   # optional: generate an asciinema .cast demo from a mock session
npm run smoke -- --provider deepseek --model deepseek-chat   # optional: real-endpoint check with your own key
```

## Contributing

Issues and pull requests are welcome: bug reports, new provider presets, compatibility notes for OpenAI-compatible endpoints, documentation, and examples. See [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Please keep the English docs (`*.md`) and Chinese docs (`*.cn.md`) in sync.

## License

MIT-NC (MIT + Non-Commercial clause): personal, educational, academic research and non-profit use is permitted; any commercial use is prohibited. See [LICENSE](LICENSE) for the full text.
