# Mogong Examples

Copy-paste starting points. Nothing here is loaded automatically.

| File | What it shows | Where to put it |
|---|---|---|
| `settings.example.json` | Provider profiles, permission rules, hooks, limits | `~/.mogong/settings.json` or `.mogong/settings.json` in a project |
| `commands/review.md` | A custom slash command using `$ARGUMENTS` | `.mogong/commands/review.md` in your project |
| `hooks/block-dangerous.sh` | `PreToolUse` hook that blocks force-pushes via a JSON `decision` | Reference it from `hooks.PreToolUse` in `settings.json` |
| `hooks/lint-changed.sh` | `PostToolUse` hook that returns `additionalContext` | Reference it from `hooks.PostToolUse` in `settings.json` |
| `statusline/statusline.sh` | `statusLine.command` that renders the state JSON from stdin as one line | Reference it from `statusLine.command` in `settings.json` |
| `mock/script.json` | Scripted `mock` provider turns (todos → Write → text) | Point `providers.mock.scriptPath` at it |

## 1. Settings

```bash
mkdir -p ~/.mogong
cp examples/settings.example.json ~/.mogong/settings.json
chmod +x examples/hooks/*.sh     # hooks are invoked as commands
```

Hook commands in `settings.example.json` use `./examples/hooks/...`, relative to the project directory the agent runs in — adjust the paths if you copy the scripts elsewhere.

## 1.1 Status line

`settings.example.json` ships a `statusLine` block using the built-in HUD (`"type": "builtin"`) with a DeepSeek balance endpoint. To drive the status line from a script instead:

```jsonc
"statusLine": {
  "type": "command",
  "command": "./examples/statusline/statusline.sh",
  "timeout": 3
}
```

The script receives the state JSON on stdin (see [Technical Architecture §5.11.2](../docs/05-technical-architecture.md)) and prints the status line to stdout — see `examples/statusline/statusline.sh`.

## 2. Custom command

```bash
mkdir -p .mogong/commands
cp examples/commands/review.md .mogong/commands/review.md
```

Then inside the TUI:

```
/review focus on error handling
```

expands to the prompt in `review.md`, with `$ARGUMENTS` replaced by `focus on error handling`.

## 3. Hooks

- `PreToolUse` with matcher `Bash`: `block-dangerous.sh` reads the hook payload from stdin and prints `{"decision":"block","reason":"..."}` when the command contains `git push ... --force`, so the tool is not executed.
- `PostToolUse` with matcher `Edit|Write`: `lint-changed.sh` returns `additionalContext`, which Mogong appends to the tool result.

Both follow the contract in [Technical Architecture §5.8.1](../docs/05-technical-architecture.md): JSON on stdin, exit code `0` (or `2` to block with stderr as the reason).

## 4. Mock provider (no API key needed)

```bash
mkdir -p /tmp/mogong-demo/.mogong && cd /tmp/mogong-demo
cat > .mogong/settings.json <<EOF
{
  "provider": "mock",
  "model": "mock",
  "providers": {
    "mock": { "type": "mock", "scriptPath": "$(cd - >/dev/null; pwd)/examples/mock/script.json" }
  }
}
EOF
mogong -p "create demo.txt" --permission-mode acceptEdits
cat demo.txt    # → Hello from the Mogong mock provider.
```

`scriptPath` is resolved relative to the directory you run `mogong` from, so the example uses an absolute path.

## 5. Demo cast (no recording tools needed to generate)

```bash
npm run build
npm run demo:cast -- /tmp/demo.cast     # writes an asciinema v2 recording of a mock session
```

Play it with `asciinema play /tmp/demo.cast`, or convert it to a GIF with `agg /tmp/demo.cast demo.gif` if you have `asciinema` / `agg` installed.
