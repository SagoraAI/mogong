#!/usr/bin/env bash
# Mogong statusLine.command example.
# The state JSON arrives on stdin; stdout (one line, or several joined by ` · `) becomes the status line.
# Configure in ~/.mogong/settings.json:
#   "statusLine": { "type": "command", "command": "./examples/statusline/statusline.sh", "timeout": 3 }
set -euo pipefail

payload="$(cat)"
# Field scraping with sed/awk so the example has no jq dependency.
field() {
  printf '%s' "$payload" | sed -n "s/.*\"$1\":\"\{0,1\}\([^\",}]*\).*/\1/p" | head -n 1
}
ratio="$(printf '%s' "$payload" | sed -n 's/.*"context":{[^}]*"ratio":\([0-9.]*\).*/\1/p' | head -n 1)"
pct="$(awk -v r="${ratio:-0}" 'BEGIN { printf "%.0f", r * 100 }')"

printf '⏺ %s · %s · ctx %s%% · %s\n' \
  "$(field model)" "$(field mode)" "$pct" "$(field sessionId)"
