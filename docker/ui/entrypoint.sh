#!/bin/sh
# Inject only public runtime settings; quote every value as a JSON string.
set -eu
VITE_API_BASE_URL=${VITE_API_BASE_URL:-http://localhost:3000}
VITE_UI_MODE=${VITE_UI_MODE:-full}
case "$VITE_UI_MODE" in full|static) ;; *) echo 'Invalid UI mode' >&2; exit 1 ;; esac
export VITE_API_BASE_URL VITE_UI_MODE
ENV_CONFIG="/tmp/hotm-ui/env-config.js"
mkdir -p /tmp/hotm-ui
LC_ALL=C awk '
function quote(value, result, i, c) {
  result = "\""
  for (i = 1; i <= length(value); i++) {
    c = substr(value, i, 1)
    if (c == "\\") result = result "\\\\"
    else if (c == "\"") result = result "\\\""
    else if (c in controls) result = result controls[c]
    else result = result c
  }
  return result "\""
}
BEGIN {
  for (i = 1; i < 32; i++) controls[sprintf("%c", i)] = sprintf("\\u%04x", i)
  printf "window.__RUNTIME_CONFIG__ = {\"VITE_API_BASE_URL\":%s,\"VITE_UI_MODE\":%s};\n", quote(ENVIRON["VITE_API_BASE_URL"]), quote(ENVIRON["VITE_UI_MODE"])
}' > "$ENV_CONFIG"
echo 'Public UI runtime settings written'
