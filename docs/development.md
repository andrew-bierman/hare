# Development

Requires [Bun](https://bun.sh/) (the version is pinned in `package.json`).

## Commands

```sh
bun install          # install workspace dependencies
bun run dev          # start dev servers (Turbo)
bun run typecheck    # TypeScript across workspaces (Turbo)
bun run lint         # bun lint
bun run fmt          # bun fmt (write); `bun run fmt:check` to verify
bun run test         # Vitest unit and integration tests (workerd)
bun run db:check     # verify D1 migrations match the Drizzle schema
```

`bun run check` runs typecheck, lint, format check and tests together, the same as CI. Use `bun run test`, not `bun test`, so tests run under Vitest and `@cloudflare/vitest-plugin`.

Linting and formatting use Bun's built-ins. Formatting settings live in `bunfig.toml` and ignored files in `.prettierignore`.

App-specific commands:

```sh
bun run --cwd apps/hare-web dev       # run only hare-web
bun run --cwd apps/hare-web test:e2e  # Playwright end-to-end tests
bun run db:sql-ratchet                # check the raw D1 SQL ratchet (also runs in CI)
```

## Database

Migrations live in `packages/data/migrations` and are generated from the Drizzle schema. The root `db:generate`, `db:migrate:*` and `db:push` scripts still point at the legacy `apps/web`.

## Deploying

Production deploys go through pull requests:

1. Open a PR. CI (`.github/workflows/ci.yml`) runs lint, the format check, `db:check`, the raw SQL ratchet, typecheck and unit tests.
2. If the change adds a D1 migration, apply it before merging by running the **Database Migration** workflow (`.github/workflows/db-migrate.yml`).
3. Merge to `main`. Cloudflare Workers Builds deploys both Workers. Do not run `wrangler deploy` from a local shell.

Native builds are uploaded to TestFlight by `.github/workflows/hare-apple-testflight.yml`.

`hare-agents` uses a 300 second deferred code update, so agents that are mid-turn finish before they pick up new code.

## Repo layout

| Path | What it is |
| --- | --- |
| `apps/hare-web` | TanStack Start web app, Better Auth, OAuth provider, `/api/v1` |
| `apps/hare-agents` | Durable Object host (`HareChat`: Think and `agents/voice`) and cron triggers |
| `apps/hare-apple` | Universal SwiftUI app for iOS, iPadOS and macOS, plus `HareKit` |
| `packages/data` | `@hare/data`: Drizzle schema, migrations and queries |
| `packages/definition` | `@hare/definition`: the agent definition schema, templates and `resolve()` |
| `packages/kit` | `@hare/kit`: shared agent helpers |
| `packages/templates` | `@hare/templates`: template registry, capability gating and locks |

`apps/web` and the packages `agent`, `api`, `app`, `auth`, `checks`, `config`, `db`, `email`, `testing`, `tools`, `types`, `typescript-config` and `ui` belong to the previous app and are being removed (see `D4` in the [roadmap](ROADMAP.md)).
