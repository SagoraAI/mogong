#!/usr/bin/env bash
# Mogong PreToolUse hook example (matcher: "Bash").
# The hook payload arrives as JSON on stdin; printing a JSON decision blocks the call.
set -euo pipefail

payload="$(cat)"
if printf '%s' "$payload" | grep -Eq '"command"[^}]*git push[^"]*--force'; then
  printf '%s\n' '{"decision":"block","reason":"Force-push is blocked by examples/hooks/block-dangerous.sh"}'
fi
exit 0
