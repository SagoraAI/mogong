# 3. Product Architecture

> Mogong design docs · Part 3 of 7 · v0.2 (2026-12-30) · [中文](03-product-architecture.cn.md) · [Back to index](index.md) · Section numbers run continuously across all docs (§3.x)

## 3.1 Product Surfaces

```
                       ┌──────────────────────────────────┐
                       │          Mogong (product)        │
                       └──────────────────────────────────┘
         ┌──────────────────────┬──────────────────────────┐
         │   Interactive TUI    │     Headless automation  │
         │  mogong              │  mogong -p ... --output- │
         │  chat · approval ·   │  format text|json        │
         │  status bar          │                          │
         └──────────────────────┴──────────────────────────┘
            Capabilities (one core, both entry points)
   ┌──────────────┬──────────────┬──────────────┬───────────────┐
   │ Model access │ Coding tools │ Safety &     │ Context /     │
   │ presets +    │ 10 built-in  │ permissions  │ memory        │
   │ custom       │ + MCP        │ modes+rules  │ memory files  │
   ├──────────────┼──────────────┼──────────────┼───────────────┤
   │ Extensions   │ Sessions     │ Config       │ Diagnostics   │
   │ Hooks/MCP/   │ persist/     │ layered      │ config/       │
   │ subagents/   │ resume/list  │ settings/env │ sessions/mcp  │
   │ commands     │              │ /CLI         │               │
   └──────────────┴──────────────┴──────────────┴───────────────┘
```

**Product surfaces users touch**:

| Surface | Vehicle | Description |
|---|---|---|
| Interactive session | TUI | Chat, tool activity, approvals, status bar, todos |
| Non-interactive | `-p` / `--output-format` | Scripts, CI, pipelines |
| Commands | Built-in `/help` etc. + `.mogong/commands/*.md` | In-session shortcuts and team prompt templates |
| Configuration | `~/.mogong/settings.json`, `.mogong/settings.json`, `.mogong/settings.local.json`, `.mcp.json` | Models, permissions, hooks, MCP |
| Project conventions | `MOGONG.md` (also reads `AGENTS.md` / `CLAUDE.md`) | Project and global memory |
| Extension points | Hooks, MCP servers, provider profiles, custom commands | Customization for individuals and teams |

## 3.2 Core User Journeys

**A. First run (three steps)**

```
Install (npm i -g mogong or build from source)
   → Configure credentials (export a preset key, or write providers in settings.json)
   → Run mogong → provider/model auto-detected → just ask
(optional) /init generates MOGONG.md; /model switches models
```

**B. One complete task (TUI)**

```
User types a task
  → spinner in the status bar; assistant thinking/text stream in
  → tool call lines: ● Grep(...) → ● Read(...) → ● Edit(...)
  → approval box pops up when needed: y allow / a always / n deny (reason optional)
  → ● Bash(npm test) → passes → assistant summarizes
  → input box returns; Ctrl+C interrupts at any time
```

**C. Automation (scripts / CI)**

```
mogong -p "task" --output-format json --permission-mode acceptEdits --allowedTools "Bash(npm test:*)"
  stdout: {"result": "...", "session_id": "...", "usage": {...}, "num_turns": 3, "is_error": false}
  stderr: [tool] ... progress logs
  exit code: 0 / 1
```

**D. Resume & switch**

```
mogong -c                       continue the latest session
mogong -r ab12cd                resume by id prefix
inside the TUI: /resume latest / /clear / /compact / /model kimi/kimi-k2-turbo-preview
```

## 3.3 UI Design

### 3.3.1 TUI Layout

```
[ approval box ]    replaces the input while active: tool name, summary, reason, y/a/n hints
[ input box ]       cursor editing, backspace, up/down history, Ctrl+C interrupt/clear/exit, Ctrl+D exit
[ status bar ]      ✻ mogong v0.1.0 · deepseek/deepseek-flash · default ｜ ↑12.3k ↓1.2k · ctx 4% · ab12cd
[ dynamic area ]    streaming text/thinking in progress, running tool (`● description` + `⎿ $ command` for Bash), live running status line (`Verb… (Ns · ↓ N tokens · thought for Ns)`), spinner (esc to interrupt)
[ transcript viewport ] completed items in an in-app scrollable viewport: user messages, assistant messages, tool calls, todos, notices; PgUp/PgDn, wheel, Ctrl+Home/Ctrl+End; when scrolled up a "Jump to bottom · Ctrl+End" hint (with new-message count) appears above the input
```

### 3.3.2 Information Display Conventions

| Element | Display |
|---|---|
| User message | `❯ text` (cyan prefix) |
| Assistant message | Body text; if present, thinking shown dimmed above as `✻ thinking summary (truncated)` |
| Tool call | `● name(summary)`; green done / red failed / gray denied; result preview max 3 lines prefixed `⎿ `, ≤120 chars/line; with duration |
| Todos | `☐ pending / ◐ in_progress / ☑ completed` |
| Notices | info (gray) / warn (yellow) / error (red) |
| Approval box | Title `Approval needed: Tool(summary)`, one reason line, options `[y] allow once  [a] always allow  [n] deny` |
| Status bar | model · provider · mode ｜ input/output tokens · context % · session id · spinner |

### 3.3.3 Headless Mode Contract

- `text`: answer streams to **stdout**; tool start/end, compaction, notices go to **stderr**
- `json`: stdout receives a single JSON object at the end only; progress logs go to stderr
- Exit codes: success 0; runtime error 1; argument/config error 1 (message on stderr)

## 3.4 Extension Product System

| Extension | Where configured | Who uses it |
|---|---|---|
| Provider profile | `providers.<name>` in `settings.json` | Individuals / teams |
| Permission rules | `permissions` in `settings.json`, CLI flags, in-session `a` | Individuals / teams |
| Hooks | `hooks` in `settings.json` | Teams (formatting, checks, notifications) |
| MCP servers | `mcpServers` in `settings.json`, project `.mcp.json` | Individuals / teams |
| Custom commands | `.mogong/commands/*.md`, `~/.mogong/commands/*.md` | Individuals / teams |
| Project memory | `MOGONG.md` (also reads `AGENTS.md`, `CLAUDE.md`) | Shared with the team |
| Web search | `settings.webSearch` or `TAVILY_API_KEY` / `BRAVE_API_KEY` | Individuals |
| Cross-session project memory | `~/.mogong/projects/<key>/MEMORY.md` (written by `/remember`) | Individuals |
| Skills | `.mogong/skills/<name>/SKILL.md`, `~/.mogong/skills/`, plugin dirs | Individuals / teams |
| Plugin packs | `~/.mogong/plugins/<name>/`, `.mogong/plugins/<name>/` (`plugin.json`); `mogong plugin add/search/remove` | Individuals / teams |

## 3.5 Data & Configuration Artifacts

```
your-project/
├── MOGONG.md                 project memory (commit to git)
├── .mcp.json                 MCP server config (commit to git)
└── .mogong/
    ├── settings.json         project settings (commit to git)
    ├── settings.local.json   local overrides (gitignore)
    ├── commands/*.md         project custom commands
    ├── skills/<name>/SKILL.md project skills
    └── plugins/<name>/       project plugins (plugin.json)

~/.mogong/
├── settings.json             global settings
├── MOGONG.md                 global memory
├── commands/*.md             global custom commands
├── skills/<name>/SKILL.md    user skills
├── plugins/<name>/           user plugins (plugin.json)
├── mcp-auth/*.json           MCP OAuth token cache (0600)
└── projects/<basename>-<hash>/
    ├── MEMORY.md             cross-session project memory (/remember)
    └── <sessionId>.jsonl     session log (append-only)
```

## 3.6 Competitors & Niche

| Project | Owner | Positioning difference |
|---|---|---|
| Closed-source commercial coding agents | Model vendors | Tied to one vendor's API and subscription, limited model choice; Mogong is vendor-neutral, aimed at compatible protocols and local models |
| OpenCode | Anomaly/SST | Full-featured platform (client/server/desktop); Mogong is lighter, bilingual (English / 中文), terminal-focused |
| Qwen Code / Kimi Code / MiMo Code | Model vendors | Serve their own models and plans; Mogong is vendor-neutral with every vendor as an equal profile |
| Open-source forwarding / proxy tools | Community | Forwarders, not complete agents; Mogong is a complete agent |

---
