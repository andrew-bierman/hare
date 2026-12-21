#!/usr/bin/env bash
# Blocks a remote migration unless D1 Time Travel returns a bookmark for now, so the database can be
# restored to just before it. From openmemory scripts/check-d1-recovery-point.sh.
set -euo pipefail
cd "$(dirname "$0")/../.."

: "${CLOUDFLARE_API_TOKEN:?CLOUDFLARE_API_TOKEN is required}"
: "${CLOUDFLARE_ACCOUNT_ID:?CLOUDFLARE_ACCOUNT_ID is required}"

timestamp=$(date -u +%Y-%m-%dT%H:%M:%SZ)
if ! bun run --cwd packages/data wrangler d1 time-travel info hare-db \
  --config wrangler.jsonc --timestamp "$timestamp" --json 2>/dev/null |
  jq -es 'length == 1 and (.[0].bookmark | strings | test("^[0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{32}$"))' \
    >/dev/null 2>&1; then
  echo 'Unable to verify a D1 Time Travel recovery point. Migration blocked.' >&2
  exit 1
fi
printf 'Verified a D1 Time Travel recovery point for %s.\n' "$timestamp"
