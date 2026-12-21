#!/usr/bin/env bash
# Deploy gate: each Workers Builds deploy runs this first. It fails while any migration in
# packages/data/migrations is unapplied on the production D1 `hare-db`; dispatch db-migrate.yml, then retry.
set -euo pipefail
cd "$(dirname "$0")/.."

output="$(bun run --cwd packages/data wrangler d1 migrations list hare-db --remote --config wrangler.jsonc 2>&1)" || {
  printf '%s\n' "$output" >&2
  echo 'Could not list D1 migrations for hare-db. Deploy blocked.' >&2
  exit 1
}
if printf '%s\n' "$output" | grep -q 'No migrations to apply'; then
  echo 'hare-db has no pending migrations.'
  exit 0
fi
printf '%s\n' "$output" >&2
echo 'hare-db has unapplied migrations. Dispatch the "Database Migration" workflow, then retry the deploy.' >&2
exit 1
