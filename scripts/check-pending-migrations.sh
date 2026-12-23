#!/usr/bin/env bash
# Deploy gate: each Workers Builds deploy runs this before deploying. Merging to main is the only
# production migration path: when packages/data/migrations has unapplied migrations on the production
# D1 `hare-db`, this applies them (after db:check and a D1 Time Travel recovery-point check), then
# re-lists to confirm none remain. Refuses to apply outside Workers Builds without explicit break-glass.
set -euo pipefail
cd "$(dirname "$0")/.."

list_migrations() {
  bun run --cwd packages/data wrangler d1 migrations list hare-db --remote --config wrangler.jsonc
}

if ! output="$(list_migrations 2>&1)"; then
  printf '%s\n' "$output" >&2
  echo 'Could not list D1 migrations for hare-db. Deploy blocked.' >&2
  exit 1
fi

if printf '%s\n' "$output" | grep -q 'No migrations to apply'; then
  echo 'hare-db has no pending migrations.'
  exit 0
fi

printf '%s\n' "$output" >&2

if [ "${WORKERS_CI:-}" != "1" ] && [ "${HARE_ALLOW_MANUAL_PROD_D1_MIGRATION:-}" != "1" ]; then
  echo 'hare-db has unapplied migrations, but this is not a Workers Builds deploy (WORKERS_CI=1).' >&2
  echo 'Refusing to apply them. Merge the migration to main so the deploy gate applies it, or set HARE_ALLOW_MANUAL_PROD_D1_MIGRATION=1 for an explicit break-glass run.' >&2
  exit 1
fi

: "${CLOUDFLARE_API_TOKEN:?CLOUDFLARE_API_TOKEN is required}"
: "${CLOUDFLARE_ACCOUNT_ID:?CLOUDFLARE_ACCOUNT_ID is required}"

if ! bun scripts/db/check-drizzle-migrations.ts; then
  echo 'db:check failed. Deploy blocked.' >&2
  exit 1
fi
if ! bash scripts/db/check-d1-recovery-point.sh; then
  echo 'D1 recovery-point check failed. Deploy blocked.' >&2
  exit 1
fi

if ! bun run --cwd packages/data wrangler d1 migrations apply hare-db --remote --config wrangler.jsonc; then
  echo 'Failed to apply pending D1 migrations to hare-db. Deploy blocked.' >&2
  echo 'Check that the Workers Builds API token (CLOUDFLARE_API_TOKEN) has D1 edit permission for hare-db.' >&2
  exit 1
fi

if ! relist="$(list_migrations 2>&1)"; then
  printf '%s\n' "$relist" >&2
  echo 'Could not verify D1 migrations after applying. Deploy blocked.' >&2
  exit 1
fi
if ! printf '%s\n' "$relist" | grep -q 'No migrations to apply'; then
  printf '%s\n' "$relist" >&2
  echo 'hare-db still has pending migrations after apply. Deploy blocked.' >&2
  exit 1
fi

echo 'Applied D1 migrations to hare-db; no migrations pending.'
