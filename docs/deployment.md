# Deployment

Production runs on Cloudflare Workers Builds. Two Workers deploy from `main`:

- `hare-web` (hosted at `hare.biermancollective.com`) depends on `hare-agents`.
- `hare-agents` (Durable Object host) should deploy first when both changed, so `hare-web`'s `HARE_AGENTS` service binding resolves.

Do not run `wrangler deploy` from a local shell for the hosted production Workers. Merge a pull request to `main` instead.

## Pull requests and CI

Open a PR against `main`. CI (`.github/workflows/ci.yml`) runs lint, the format check, `bun run db:check`, `bun run db:sql-ratchet`, typecheck, unit tests and the E2E suite. Schema changes must pass `db:check` (committed migrations match the Drizzle schema and contain no data writes) and `db:sql-ratchet` (no stray remote Wrangler D1 commands) before merge.

## Production migrations and the deploy gate

Migrations live in `packages/data/migrations` and are generated from the Drizzle schema with `bun run db:generate`.

**Merging to `main` is the only production migration path.** There is no separate manual migration workflow or manual production apply script. When a PR with a new migration is merged to `main`, Cloudflare Workers Builds starts a deploy for each Worker. Each deploy command starts with:

```sh
scripts/check-pending-migrations.sh
```

The gate is fail-closed:

1. It lists pending migrations against the production D1 database `hare-db` with Wrangler.
2. If there are none, it exits `0` without applying anything and the Worker deploy proceeds.
3. If migrations are pending, it refuses outside Cloudflare Workers Builds (unless the explicit `HARE_ALLOW_MANUAL_PROD_D1_MIGRATION=1` break-glass variable is set for an incident).
4. Inside Workers Builds it requires `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, runs `bun scripts/db/check-drizzle-migrations.ts` and the D1 Time Travel recovery-point check, then applies the pending migrations to `hare-db`.
5. It lists migrations again and fails if anything is still pending. Only a clean final list lets the Worker deploy continue.

Any failure blocks the deploy: code never runs against a schema that was not migrated. The Workers Builds API token must have **D1 edit permission** for `hare-db`. Without it, the apply step fails and the deploy stays blocked; grant the permission on the token and update the Workers Builds secret.

If the gate fails, fix the underlying problem (for example the token permission, a failed migration check or a failed recovery-point check), then rerun the failed Workers Builds deploy from the Cloudflare dashboard, or push a follow-up fix to `main`. Do not bypass the gate by applying migrations by hand.

### Before merging `0010_true_roxanne_simpson.sql`

Migration `0010_true_roxanne_simpson.sql` may already have been applied to production by hand before this gate existed, without a matching `d1_migrations` row. If it was, the gate would try to apply it again and fail. Before merging, check whether the `model_catalog` columns from that migration already exist:

```sh
bun run --cwd packages/data wrangler d1 execute hare-db --remote \
  --config wrangler.jsonc --command 'PRAGMA table_info(model_catalog);'
```

If the output includes `max_output_tokens`, `supports_vision`, `supports_structured_output`, `supports_reasoning` and `cache_write`, record the migration as applied instead of applying it again:

```sh
bun run --cwd packages/data wrangler d1 execute hare-db --remote \
  --config wrangler.jsonc \
  --command "INSERT INTO d1_migrations (name) VALUES ('0010_true_roxanne_simpson.sql');"
```

If any of those columns are missing, do not run the `INSERT`; let the deploy gate apply the migration normally.

## Rollback

Use D1 Time Travel to inspect and restore `hare-db` to a point before a bad migration or deploy:

```sh
# Find a bookmark (or pass --timestamp to inspect a specific time)
bun run --cwd packages/data wrangler d1 time-travel info hare-db --config wrangler.jsonc --json

# Restore to a bookmark (or pass --timestamp instead of --bookmark)
bun run --cwd packages/data wrangler d1 time-travel restore hare-db \
  --config wrangler.jsonc --bookmark <bookmark>
```

Time Travel restores act on the remote database and return a new bookmark; restore only to a point inside your plan's retention window, then redeploy or fix forward as needed. After restoring, confirm the migration state with the deploy gate (`scripts/check-pending-migrations.sh`) before the next deploy.

## Other deployment notes

- Native builds are uploaded to TestFlight by `.github/workflows/hare-apple-testflight.yml`.
- `hare-agents` uses a 300 second deferred code update, so agents that are mid-turn finish before they pick up new code.
- Each `hare-web` build embeds a build ID (`WORKERS_CI_COMMIT_SHA`, `GITHUB_SHA`, or a timestamp in local builds) and serves it from `GET /api/version` with `Cache-Control: no-store`.
- Open tabs check `/api/version` on focus/visibility change and every 5 minutes, offering **Reload** when a new build is live. See [Development](development.md#deploys-and-open-tabs) for details.
