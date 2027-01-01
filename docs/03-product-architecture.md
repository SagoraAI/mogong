# 3. Product Architecture

> Mogong design docs · Part 3 of 7 · v0.2.0 (2027-01-01) · [中文](03-product-architecture.cn.md) · [Back to index](index.md) · Section numbers run continuously across all docs (§3.x)

## 3.1 Product Surfaces

```
                       ┌──────────────────────────────────┐
                       │          Mogong (product)        │
                       └──────────────────────────────────┘
         ┌──────────────────────┬──────────────────────────┐
         │  Interactive TUI     │  Headless automation     │
         │  mogong              │  mogong -p ...           │
         │  chat · approval ·   │  --output-format         │
         │  status bar          │  text|json|stream-json   │
         └──────────────────────┴──────────────────────────┘
        ┌──────────────────────────────────────────────────┐
        │  ACP server  mogong acp (for editors / IDEs)     │
        └──────────────────────────────────────────────────┘
            Capabilities (one core, all three entry points)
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

| Surface             | Vehicle                                                                                        | Description                                       |
| ------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Interactive session | TUI                                                                                            | Chat, tool activity, approvals, status bar, todos |
| Non-interactive     | `-p` / `--output-format` (`text` / `json` / `stream-json`)                                     | Scripts, CI, pipelines, IDE event consumption     |
| ACP server          | `mogong acp` (stdio NDJSON JSON-RPC)                                                           | Editor / IDE integration on the same event stream |
| Commands            | Built-in `/help` etc. + `.mogong/commands/*.md`                                                | In-session shortcuts and team prompt templates    |
| Configuration       | `~/.mogong/settings.json`, `.mogong/settings.json`, `.mogong/settings.local.json`, `.mcp.json` | Models, permissions, hooks, MCP                   |
| Project conventions | `MOGONG.md` (also reads `AGENTS.md` / `CLAUDE.md`)                                             | Project and global memory                         |
| Extension points    | Hooks, MCP servers, provider profiles, custom commands                                         | Customization for individuals and teams           |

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
[ tip line ]        one rotating `Tip: ...` / `提示：...` line above the input (changes every 15s)
[ input box ]       cursor editing, backspace, up/down history (Ctrl+R history search), Shift+Tab permission mode cycle, Alt+P model picker, Ctrl+T show/hide todos, Ctrl+L redraw, Ctrl+C interrupt/clear/exit, Ctrl+D exit
[ status bar ]      ✻ mogong v0.2.0 · deepseek/deepseek-flash · default ｜ ↑12.3k ↓1.2k · ctx 4% · ab12cd
[ dynamic area ]    streaming text (streaming thinking text is hidden in condensed mode), running tool (`● description · 4m 19s` + multi-line `  ⎿  $ command` preview for Bash, with the last line ending `… (elapsed)` when over 5 lines or too wide, plus the `     (ctrl+b to run in background)` hint), live running status line (`✽ Verb… (4m 19s · ↓ 86.1k tokens · thought for Ns)` with star frames `/ · ✢ ✳ ✶ ✻ ✽`), spinner (esc to interrupt)
[ transcript viewport ] in-app scrollable history: user messages, assistant body text, turn activity lines, background-command completion notices, todos, notices; by default a condensed session view (completed tool calls and thinking within a turn fold into one activity line while the running tool stays live below it); left-click anywhere in the transcript or press Ctrl+O to expand the details (each tool call/thinking item plus interstitial assistant text); in the detailed view clicking an expandable item toggles it while clicking elsewhere (or pressing Ctrl+O again) folds back to the condensed view; PgUp/PgDn, wheel, Ctrl+Home/Ctrl+End; when scrolled up a "Jump to bottom · Ctrl+End" hint (with new-message count) appears above the input
```

### 3.3.2 Information Display Conventions

| Element                                     | Display                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| User message                                | `❯ text` (cyan prefix)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Turn activity line (default condensed view) | One line indented two spaces, **always in fixed English wording (never translated)**: `  Thought for 2m 55s, ran 1 shell command`; full form `  Thought for 7m 0s, edited 1 file, searched for 2 patterns, read 1 file, listed 1 directory, called 1 tool, ran 1 shell command · 1 failed` (clauses joined by `, `, correct singular/plural, only the first clause capitalized); not dimmed while its turn is active, dimmed after completion, failure count in red; interstitial assistant text is hidden in the condensed view (only the final response text stays). Left-click anywhere in the transcript or press Ctrl+O to expand details                                         |
| Turn completion line                        | After the final reply, one blank line then a dim line: `✻ Cogitated for 5m 50s · done 7:41` — `✻` + completion verb (`Baked/Brewed/Churned/Cogitated/Cooked/Crunched/Sautéed/Worked`, chosen deterministically from the turn seed) + `for <turn duration>` + ` · done <local H:MM>` (24h); shown when a turn completes normally or hits max_turns, hidden on abort/error                                                                                                                                                                                                                                                                                                                             |
| Background command notice                   | Column-0 line: `Background command "Run steady baseline and timers A/B" completed (exit code 0)` / `Background command "Wait for steady A/B completion" failed with exit code 1` (not indented; breaks activity-line groups); when a background command finishes while idle the next turn starts automatically to hand the result to the model (no `❯` user message shown)                                                                                                                                                                                                                                                                                                                           |
| Assistant message                           | Body text is rendered as Markdown (`#` headings removed and bold, h1 italic+underline; `**bold**`, `*italic*`, `` `inline code` `` yellow, code blocks gray, lists `- `/`1. ` with task lists `☐`/`☑` and nested/hanging indents, `│ ` blockquotes in italic, aligned tables, links shown as cyan underlined text; no strikethrough; blank lines between blocks; plain text without syntax takes the original fast path; also rendered while streaming); in the expanded details, thinking shown dimmed above as a single line `✻ thinking summary` (truncated to the terminal width, ending with `… (ctrl+o to expand)` when cut) — click the line (or Ctrl+O) to reveal/collapse the full thinking |
| Tool call (in expanded details)             | `● name(summary)`; green done / red failed / gray denied; backgrounded Bash results show `Running in the background`; Bash results hide the `Exit code: 0` / `stdout:` / `stderr:` boilerplate (failures keep `Exit code: N`); result preview max 3 lines, first prefixed `  ⎿  ` and continuations indented 5 columns, ≤120 chars/line, ending with `… (N lines) (ctrl+o to expand)` when truncated; left-click the item expands/collapses the full output; with duration                                                                                                                                                                                                                           |
| Todos                                       | `☐ pending / ◐ in_progress / ☑ completed`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Notices                                     | info (gray) / warn (yellow) / error (red)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Approval box                                | Title `Approval needed: Tool(summary)`, one reason line, options `[y] allow once  [a] always allow  [n] deny`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Status bar                                  | model · provider · mode ｜ input/output tokens · context % · session id · spinner                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

### 3.3.3 Keyboard Shortcuts

| Keys                                         | Action                                                                                                                                              |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Enter` / trailing `\` + `Enter`             | Send / newline (multiline input)                                                                                                                    |
| `Tab` / `↑` `↓`                              | Complete slash command / input history                                                                                                              |
| `Shift+Tab`                                  | Cycle permission mode: `default → acceptEdits → plan → default` (shown in the status bar)                                                           |
| `Alt+P` (meta+p)                             | Open model picker                                                                                                                                   |
| `Ctrl+R`                                     | History search: incremental query filter, `Ctrl+R` next, `Esc`/`Tab` accept, `Enter` execute, `Ctrl+C` cancel                                       |
| `Ctrl+T`                                     | Show/hide the todo list                                                                                                                             |
| `Ctrl+L`                                     | Clear screen and redraw the whole frame                                                                                                             |
| `Ctrl+O`                                     | Toggle condensed / detailed (transcript) view; left-clicking anywhere in the transcript does the same                                               |
| `Ctrl+E` (detailed view)                     | Toggle expand-all ↔ collapsed previews; `Esc` or `q` (when input is empty) exits the detailed view                                                  |
| `Ctrl+B`                                     | Move the running foreground Bash to the background (hint `(ctrl+b to run in background)`; inside tmux `ctrl+b ctrl+b (twice)`)                      |
| `Ctrl+C` / `Ctrl+Shift+C`                    | Copy the selection when one exists (`Ctrl+C` also clears it); idle with no selection clears input / exits on second press; interrupts while running |
| `Ctrl+V` / right-click                       | Paste clipboard (multi-line collapses to a placeholder)                                                                                             |
| `PgUp`/`PgDn`, wheel, `Ctrl+Home`/`Ctrl+End` | Scroll transcript / top / bottom                                                                                                                    |
| Left drag / right-click                      | Drag-select copies on release / right-click copies selection or pastes when none                                                                    |

Keybindings can be customized in `~/.mogong/keybindings.json` (format: `[{ "context": "Global", "bindings": { "ctrl+t": "app:toggleTodos", ... } }]`; `null` unbinds; `ctrl+c`/`ctrl+d` are reserved; modifiers `ctrl`/`alt`/`meta`/`shift`, key aliases `esc`/`return`/`space`/arrows, and space-separated multi-key chords are supported; invalid entries are ignored with load warnings).

### 3.3.4 Headless Mode Contract

- `text`: answer streams to **stdout**; tool start/end, compaction, notices go to **stderr**
- `json`: stdout receives a single JSON object at the end only; progress logs go to stderr
- `stream-json`: stdout emits NDJSON events (one JSON object per line) for incremental consumption by scripts / IDEs; progress logs still go to stderr
- Exit codes: success 0; runtime error 1; argument/config error 1 (message on stderr)

## 3.4 Extension Product System

| Extension                    | Where configured                                                                                          | Who uses it                               |
| ---------------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Provider profile             | `providers.<name>` in `settings.json`                                                                     | Individuals / teams                       |
| Permission rules             | `permissions` in `settings.json`, CLI flags, in-session `a`                                               | Individuals / teams                       |
| Hooks                        | `hooks` in `settings.json`                                                                                | Teams (formatting, checks, notifications) |
| MCP servers                  | `mcpServers` in `settings.json`, project `.mcp.json`                                                      | Individuals / teams                       |
| Custom commands              | `.mogong/commands/*.md`, `~/.mogong/commands/*.md`                                                        | Individuals / teams                       |
| Project memory               | `MOGONG.md` (also reads `AGENTS.md`, `CLAUDE.md`)                                                         | Shared with the team                      |
| Web search                   | `settings.webSearch` or `TAVILY_API_KEY` / `BRAVE_API_KEY`                                                | Individuals                               |
| Cross-session project memory | `~/.mogong/projects/<key>/MEMORY.md` (written by `/remember`)                                             | Individuals                               |
| Skills                       | `.mogong/skills/<name>/SKILL.md`, `~/.mogong/skills/`, plugin dirs                                        | Individuals / teams                       |
| Plugin packs                 | `~/.mogong/plugins/<name>/`, `.mogong/plugins/<name>/` (`plugin.json`); `mogong plugin add/search/remove` | Individuals / teams                       |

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
├── keybindings.json          custom keybindings ({ context, bindings } blocks)
└── projects/<basename>-<hash>/
    ├── MEMORY.md             cross-session project memory (/remember)
    └── <sessionId>.jsonl     session log (append-only)
```

## 3.6 Competitors & Niche

| Project                                | Owner         | Positioning difference                                                                                                                    |
| -------------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Closed-source commercial coding agents | Model vendors | Tied to one vendor's API and subscription, limited model choice; Mogong is vendor-neutral, aimed at compatible protocols and local models |
| OpenCode                               | Anomaly/SST   | Full-featured platform (client/server/desktop); Mogong is lighter, bilingual (English / 中文), terminal-focused                           |
| Qwen Code / Kimi Code / MiMo Code      | Model vendors | Serve their own models and plans; Mogong is vendor-neutral with every vendor as an equal profile                                          |
| Open-source forwarding / proxy tools   | Community     | Forwarders, not complete agents; Mogong is a complete agent                                                                               |

---
