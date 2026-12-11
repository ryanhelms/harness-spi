#!/usr/bin/env bash
# 15-line Bash exec provider implementing harness-discovery@1 (zero SDK required).
set -euo pipefail
REQ="$(cat)"
REQ_ID="$(printf '%s' "$REQ" | sed -n 's/.*"id"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')"
OP="$(printf '%s' "$REQ" | sed -n 's/.*"op"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')"
[ -z "$REQ_ID" ] && REQ_ID="req"
PROVIDER="example-bash-discovery"

case "$OP" in
  detect)
    printf '{"spi":"0.1","id":"%s","ok":true,"provider":"%s","result":{"detectedIds":["claude","cursor"],"harnesses":{"claude":{"configDir":"%s/.claude","adapter":"claude"},"cursor":{"configDir":"%s/.cursor","adapter":"cursor"}}}}\n' "$REQ_ID" "$PROVIDER" "$HOME" "$HOME"
    ;;
  resolve-homes)
    printf '{"spi":"0.1","id":"%s","ok":true,"provider":"%s","result":{"homes":{"claude":"%s/.claude","cursor":"%s/.cursor"}}}\n' "$REQ_ID" "$PROVIDER" "$HOME" "$HOME"
    ;;
  *)
    printf '{"spi":"0.1","id":"%s","ok":false,"provider":"%s","error":{"code":"UNSUPPORTED_OP","message":"Unsupported op: %s","retryable":false}}\n' "$REQ_ID" "$PROVIDER" "$OP"
    ;;
esac
