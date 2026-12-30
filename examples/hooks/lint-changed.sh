#!/usr/bin/env bash
# Mogong PostToolUse hook example (matcher: "Edit|Write").
# Reads the hook payload JSON from stdin and prints additionalContext,
# which Mogong appends to the tool result shown to the model.
set -euo pipefail

payload="$(cat)"
file="$(printf '%s' "$payload" | sed -n 's/.*"file_path":"\([^"]*\)".*/\1/p' | head -n 1)"
if [ -n "$file" ]; then
  printf '{"additionalContext":"Edited %s — remember to run the test suite before finishing."}\n' "$file"
else
  printf '%s\n' '{"additionalContext":"Files were modified — remember to run the test suite before finishing."}'
fi
exit 0
