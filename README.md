# Hare

A hosted builder for AI agents on the Cloudflare Agents SDK.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)
[![CI](https://github.com/andrew-bierman/hare/actions/workflows/ci.yml/badge.svg)](https://github.com/andrew-bierman/hare/actions/workflows/ci.yml)

Hare lets you configure AI agents as versioned JSON definitions—instructions, models from a live catalog, tools, MCP servers, voice, approval rules, and spend caps—and chat with them by text or voice on the web, iPhone, iPad, and Mac. Every agent turn is metered against an append-only ledger with org and agent daily caps. The design goal is for every action to be reachable from every interface (web, native, API, MCP, CLI, and SDK) through one operations layer.

Live site: [hare.biermancollective.com](https://hare.biermancollective.com)

## What you can do today

- **Versioned agent configs (`hare.agent/v1`)** — Define instructions, model selection from a synced Workers AI catalog, effective reasoning effort, timeout/fallback behavior, compaction, and editable memory; save changes as immutable versions.
- **Templates** — Start from built-in templates (`assistant`, `web-researcher`, `notes`, `planner`, `support`, `mcp-connector`, `voice-assistant`) with capability gating and locked fields.
- **Tools & approvals** — Toggle built-in tools (tool search, web search, web fetch, reminders, history search, workspace) with result caps and per-tool / per-MCP-server approval rules (`always` / `ask` / `never` / `auto`).
- **MCP client servers** — Connect agents to external MCP servers with per-member OAuth reconciliation.
- **Voice calls** — Chat by voice on web and native apps using definition-selected Workers AI STT and TTS over `agents/voice` protocol v1, with idle call hangup.
- **Metered spend & caps** — Track usage in an append-only integer micro-USD ledger with pre-turn and step gates, immediate per-turn cost display, `web_search` pricing, hourly reconciliation, and real refusal reasons for credits, caps, and suspension.
- **Web app (`hare-web`)** — GitHub sign-in via Better Auth, orgs with invite links and members, chat with message queueing/retry/draft persistence, live-catalog settings, Home dashboard, org Usage page, and platform Admin page.
- **Native SwiftUI app (`apps/hare-apple`)** — Universal iOS, iPadOS, and macOS app with OAuth PKCE sign-in, WebSocket chat, voice calls, and settings generated from the definition JSON Schema.
- **Sub-agents & background runs** — Hand work to other agents in the org, inline or in the background with streamed progress, budgets, and spend rolled up to the parent's cap.
- **Coming next** — One operations layer behind Elysia `/api/v1` + OpenAPI, MCP server, CLI & SDK (K1/K2), APNs push (S4), attachments (A15), scheduled tasks (A16), AI Gateway frontier models + BYOK (A9), and Stripe billing (B1). See [docs/ROADMAP.md](docs/ROADMAP.md).

## How it works

Hare runs as two Cloudflare Workers plus a native SwiftUI client, so frequent web deploys do not restart live agent Durable Objects:

- **`hare-web`** — TanStack Start SSR app on Workers handling the UI, Better Auth (with GitHub sign-in, orgs, and OAuth PKCE for native clients), `/api/v1` routes, and connect-token minting. Proxies `/agents/*` to `hare-agents` over a service binding.
- **`hare-agents`** — Durable Object host running `HareChat` (`Think` + `agents/voice`), reading the active agent definition per turn, enforcing ledger gates, reconciling MCP servers, and running scheduled catalog refreshes (`0 */6 * * *`) and ledger reconciliation (`5 * * * *`).
- **D1 (`hare-db`)** — Registry, auth tables, model catalog, and ledger entries accessed via Drizzle ORM (`@hare/data`).
- **AI Gateway (`hare`)** — All model requests route through a named gateway with per-org and per-agent metadata for logging and budget tracking.
- **`apps/hare-apple`** — Universal SwiftUI app powered by `HareKit`, connecting to `hare-web` for OAuth/REST and to `HareChat` over WebSocket.

Key architectural constraints:

- **One definition format** — Agent configs are validated against `hare.agent/v1` (`@hare/definition`) and stored as immutable versions. Both web and native settings derive from the same schema.
- **Layered spend protection** — Pre-turn reservations and per-step charges run against an append-only micro-USD ledger with org and agent daily caps, backed by hourly reconciliation and AI Gateway metadata.
- **Deferred DO updates** — `hare-agents` uses a 300s deferred code update strategy so busy agents finish in-flight turns before adopting new code.
- **Auth & connect tokens** — Clients authenticate with `hare-web` (cookie session or OAuth PKCE) and exchange a short-lived EdDSA connect token before opening a WebSocket to `HareChat`.

```mermaid
flowchart LR
  Web["Browser"] --> HareWeb
  Apple["iPhone / iPad / Mac<br/>(SwiftUI + HareKit)"] --> HareWeb
  Apple -- "WebSocket" --> HareAgents

  subgraph CF["Cloudflare"]
    HareWeb["hare-web<br/>(TanStack Start + Better Auth)"]
    HareAgents["hare-agents<br/>(HareChat: Think + agents/voice)"]
    D1[("D1 hare-db<br/>(Drizzle)")]
    AIG["AI Gateway<br/>(hare)"]
    WAI["Workers AI"]

    HareWeb -- "service binding" --> HareAgents
    HareWeb --> D1
    HareAgents --> D1
    HareAgents --> AIG --> WAI
  end
```

## Repo layout

### Apps

| Path | Description |
| --- | --- |
| `apps/hare-web` | TanStack Start web app, Better Auth, OAuth provider, and API routes (Workers) |
| `apps/hare-agents` | Durable Object host (`HareChat`: Think + `agents/voice`), cron triggers (Workers) |
| `apps/hare-apple` | Universal SwiftUI app for iOS, iPadOS, and macOS plus `HareKit` |
| `apps/web` | Legacy web app (being removed — see `D4` in [docs/ROADMAP.md](docs/ROADMAP.md)) |

### Packages

| Path | Description |
| --- | --- |
| `packages/data` | `@hare/data` — Drizzle schema, migrations, and queries for `hare-db` |
| `packages/definition` | `@hare/definition` — Agent definition v1 Zod schema, templates, and `resolve()` |
| `packages/kit` | `@hare/kit` — Shared agent helpers as plain functions |
| `packages/templates` | `@hare/templates` — Template registry, capability gating, and locks |

Legacy packages from the old app (being removed alongside `apps/web`): `agent`, `api`, `app`, `auth`, `checks`, `config`, `db`, `email`, `testing`, `tools`, `types`, `typescript-config`, `ui`.

## Development

Requires [Bun](https://bun.sh/) (`1.5.0` pinned in `package.json`).

```sh
bun install          # Install workspace dependencies
bun run dev          # Start dev servers (Turbo)
bun run typecheck    # TypeScript check across workspaces (Turbo)
bun run lint         # Biome lint
bun run fmt          # Biome format (write); use `bun run fmt:check` to verify
bun run test         # Vitest unit/integration tests (workerd)
bun run db:check     # Verify D1 migrations match the Drizzle schema
```

Run `bun run check` to execute `typecheck`, `lint`, `fmt:check`, and `test` together (mirrors CI). Use `bun run test` rather than `bun test` so tests run under Vitest + `@cloudflare/vitest-plugin`.

Useful app-specific commands:

```sh
bun run --cwd apps/hare-web dev       # Run only hare-web locally
bun run --cwd apps/hare-web test:e2e  # Run Playwright E2E tests for hare-web
bun run db:sql-ratchet                # Check raw D1 SQL ratchet (run in CI)
```

Note: root `db:generate`, `db:migrate:*`, and `db:push` scripts still point at legacy `apps/web`. For the revamp schema, migrations live in `packages/data/migrations`.

## Deploying

Production deploys are automated through pull requests:

1. Open a PR → CI (`.github/workflows/ci.yml`) runs lint, format check, `db:check`, raw SQL ratchet, typecheck, and unit tests.
2. If the change includes D1 schema migrations (`packages/data/migrations`), apply them manually **before** merging by dispatching the **Database Migration** workflow (`.github/workflows/db-migrate.yml`).
3. Merge to `main` → Cloudflare Workers Builds deploys automatically. Do **not** run `wrangler deploy` from a local shell.

Native builds are uploaded to TestFlight via `.github/workflows/hare-apple-testflight.yml`.

Self-hosting: see [docs/self-hosting.md](docs/self-hosting.md).

## Roadmap

Hare tracks merged work, open PRs, and upcoming units in [docs/ROADMAP.md](docs/ROADMAP.md).
The target architecture and revamp specs live in [docs/revamp/](docs/revamp/), starting with [02-architecture.md](docs/revamp/02-architecture.md).
Design changes prioritize one shared operations layer (`@hare/core`) across web, native, API, MCP, CLI, and SDK.

## License

MIT License.
