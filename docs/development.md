# Development

Requires [Bun](https://bun.sh/) (the version is pinned in `package.json`).

## Commands

```sh
bun install          # install workspace dependencies
bun run dev          # start dev servers (Turbo + portless)
bun run dev:raw      # start dev servers without portless (PORTLESS=0)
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
bun run --cwd apps/hare-web dev       # run only hare-web (under portless)
bun run --cwd apps/hare-web dev:app   # run only hare-web without portless
bun run --cwd apps/hare-web test:e2e  # Playwright end-to-end tests
bun run db:sql-ratchet                # check the raw D1 SQL ratchet (also runs in CI)
```

## Local dev URLs (portless)

`bun run dev` runs `hare-web` under [portless](https://github.com/vercel-labs/portless), giving each checkout a stable `.localhost` URL instead of guessing ports. `hare-agents` runs inside `hare-web`'s Vite dev server as an auxiliary Worker, so it shares the same origin and has no separate dev server or URL.

- **Main checkout:** `https://hare-web.localhost`
- **Linked git worktree:** `https://<branch>.hare-web.localhost` (portless prefixes the last `/` segment of the branch name; e.g. branch `portless-dev` serves at `https://portless-dev.hare-web.localhost`)
- **Find the active URL (for scripts and agents):**
  ```sh
  bunx portless list             # list all active routes
  bunx portless get hare-web     # print this checkout's URL
  ```
- **Escape hatch (no proxy):** `bun run dev:raw` (sets `PORTLESS=0`, passed through by `turbo.json`), or `bun run --cwd apps/hare-web dev:app`.
- **Without HTTPS / port 443:** the first default run starts an HTTPS proxy on port 443 and installs a local CA (may prompt for `sudo`). To run plain HTTP on an unprivileged port instead, set `PORTLESS_HTTPS=0 PORTLESS_PORT=1355`.

### Auth and origin config

In `apps/hare-web/vite.config.ts`, `command === 'serve'` (outside `HARE_E2E`) passes `PORTLESS_URL` into both Workers as `BETTER_AUTH_URL` (`hare-web`) and `HARE_WEB_ORIGIN` (`hare-agents`). That keeps Better Auth's `baseURL`, `trustedOrigins`, GitHub OAuth `redirect_uri`, and `hare-agents`' connect-token issuer and `Origin` checks aligned with the active portless URL.

Leave `BETTER_AUTH_URL` and `HARE_WEB_ORIGIN` commented out in `.dev.vars` (see `.dev.vars.example`); Wrangler's `.dev.vars` overrides `vite.config.ts` vars. Only set them when running `bun run dev:raw`, Playwright E2E (`http://localhost:5173`), or a custom origin. Your local GitHub OAuth app's callback URL must match `<origin>/api/auth/callback/github`.

## Database

Migrations live in `packages/data/migrations` and are generated from the Drizzle schema with `bun run db:generate`. `bun run db:check` verifies they match the schema and contain no data writes; `bun run db:sql-ratchet` verifies no stray remote D1 commands were added.

## Deploying

Production deploys go through pull requests:

1. Open a PR. CI (`.github/workflows/ci.yml`) runs lint, the format check, `db:check`, the raw SQL ratchet, typecheck and unit tests.
2. Merge to `main`. Cloudflare Workers Builds deploys both Workers. Do not run `wrangler deploy` from a local shell.
3. Each Workers Builds deploy first runs `scripts/check-pending-migrations.sh`. Merging to `main` is the only production migration path: the gate lists pending migrations on `hare-db`, applies them in the build, and verifies none remain. A failure blocks the deploy; fix the cause and rerun the deploy. See [Deployment](deployment.md).

Native builds are uploaded to TestFlight by `.github/workflows/hare-apple-testflight.yml`.

`hare-agents` uses a 300 second deferred code update, so agents that are mid-turn finish before they pick up new code.

### Deploys and open tabs

Each `hare-web` build embeds a build ID (`WORKERS_CI_COMMIT_SHA`, `GITHUB_SHA`, or a timestamp in local builds) and serves it from `GET /api/version` with `Cache-Control: no-store`.

- Open tabs check `/api/version` on window focus/visibility change and every 5 minutes. When a new build is live, a single persistent toast offers **Reload** without closing live chat WebSockets.
- Once an update is known, navigating to another route triggers a full document load after flushing in-progress chat drafts to `localStorage`, so the browser fetches the new bundle cleanly.
- If a tab hits a stale chunk (`vite:preloadError` / dynamic import failure) or a server-function ID from a previous deploy (marked `410` with `x-hare-stale: 1` by `src/server.ts`), it flushes drafts and reloads once per 60 seconds; if the guard blocks a repeat reload, it shows the update toast instead of an error screen.

## Repo layout

| Path | What it is |
| --- | --- |
| `apps/hare-web` | TanStack Start web app, Better Auth, OAuth provider, `/api/v1` |
| `apps/hare-agents` | Durable Object host (`HareChat`: Think and `agents/voice`) and cron triggers |
| `apps/hare-apple` | Universal SwiftUI app for iOS, iPadOS and macOS, plus `HareKit` |
| `packages/core` | `@hare/core`: operations layer and Elysia `/api/v1` API |
| `packages/data` | `@hare/data`: Drizzle schema, migrations and queries |
| `packages/definition` | `@hare/definition`: the agent definition schema, templates and `resolve()` |
| `packages/kit` | `@hare/kit`: shared agent helpers |
| `packages/templates` | `@hare/templates`: template registry, capability gating and locks |
