#!/usr/bin/env bash
# Applies packages/data/migrations to the production D1 `hare-db`. Run by .github/workflows/db-migrate.yml
# (workflow_dispatch only). Adapted from openmemory scripts/apply-d1-migrations-remote.sh.
# Do not dispatch before the hare-db reset (unit R1): the old app's tables share names with the new ones.
set -euo pipefail
cd "$(dirname "$0")/../.."

if [ "${GITHUB_ACTIONS:-}" != "true" ] && [ "${HARE_ALLOW_MANUAL_PROD_D1_MIGRATION:-}" != "1" ]; then
  echo "Refusing to apply remote D1 migrations outside GitHub Actions." >&2
  echo "Set HARE_ALLOW_MANUAL_PROD_D1_MIGRATION=1 only for an explicit break-glass run." >&2
  exit 1
fi

: "${CLOUDFLARE_API_TOKEN:?CLOUDFLARE_API_TOKEN is required}"
: "${CLOUDFLARE_ACCOUNT_ID:?CLOUDFLARE_ACCOUNT_ID is required}"

bun scripts/db/check-drizzle-migrations.ts
bash scripts/db/check-d1-recovery-point.sh

bun run --cwd packages/data wrangler d1 migrations apply hare-db --remote --config wrangler.jsonc
