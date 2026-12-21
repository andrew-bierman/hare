# Hare Roadmap

Internal status and direction for the Hare revamp, grounded in merged PRs on `main` and the plans in [`docs/revamp/`](revamp/).

## What Hare is

Hare is a hosted AI agent platform on Cloudflare Workers, Durable Objects, and the Cloudflare Agents SDK. People sign in with GitHub, create orgs and agents from templates backed by a live model catalog, and chat with them over web and native SwiftUI apps with metered usage and spend caps.

## Done

### Agents & runtime
- Definition schema (`hare.agent/v1`), `assistant` template, and `resolve()` — A1 (#354)
- Ported Tern's agent helpers into `@hare/kit` — A2 (#352)
- Workers AI model catalog sync into D1 on an hourly cron, with on-demand SWR refresh — A3 (#356, #383, #388)
- `HareChat` core: definition per turn, named AI Gateway metadata, effective reasoning effort, timeout/fallback, queueing, compaction — A4 (#360)
- Definition-driven tools: tool search, web search, web fetch, reminders, history search, workspace toggle, result cap — A6 (#361)
- MCP client server reconciliation with per-member OAuth — A7 (#367)
- Template system (`@hare/templates`) with registry, capability gating, locks, and upstream coverage check — T0 (#357)
- M1 templates: `web-researcher`, `notes`, `planner`, `support` — T1 (#363); `mcp-connector`, `voice-assistant` — T2 (#368)
- Agents/Think SDK parity audit (`docs/revamp/06-sdk-parity.md`) with drift test — A12 (#403)
- Per-tool and per-MCP-server approval (`always` / `ask` / `never` / `auto`) via `needsApproval` — A14 (#407)

### Voice
- Voice calls in `HareChat` with definition-chosen Workers AI STT and TTS — A8 (#364)
- Voice enabled by default for orgs and agents, with idle call hangup (#395)
- Native voice calls over `agents/voice` protocol v1 — S3 (#385)

### Billing & spend
- Ledger and spend caps: integer micro-USD, append-only entries, turn/step gates, hourly reconciliation — A5 (#374)
- `web_search` priced at Ceramic's list price (#377)
- Org Usage page and platform Admin page — W4 (#387)
- Real refusal reasons for credits, caps, and suspension (#398)
- Immediate per-turn cost display (#393) and daily spend cap hidden until enforced (#366)

### Web app
- Scaffolded `hare-web`, `hare-agents`, and `@hare/{definition,kit,data}` — F1 (#350)
- Better Auth, orgs, and auth guards in `hare-web` — F3 (#355)
- Connect tokens and `hare-agents` route guard — F4 (#358)
- Web shell: sidebar, org switcher, agents list, New agent dialog — W1 (#359)
- Agent chat: AI Elements over `useAgentChat` with connect tokens, queueing, retry, draft persistence — W2 (#362)
- Agent settings: live catalog pickers, effective reasoning effort, versioned save, memory editor — W3 (#365)
- Org invite links and Members page — W5 (#371)
- Public landing page with `HARE_LAUNCHED` flag (#386)
- Orange shadcn preset (#379), neutral focus rings (#400), separate Organization vs Hare platform sidebar (#399)
- Mobile New agent dialog scrolling (#380), reload once on stale route chunks (#394), keep chat visible when socket drops (#402)
- Playwright E2E suite for `hare-web`, dropping `apps/web`'s E2E job (#396, #397)

### Native app (iOS/macOS)
- Scaffolded universal SwiftUI app (`apps/hare-apple`) and `HareKit` — S1 (#370)
- Native client contract: OAuth PKCE sign-in, `/api/v1`, real `HareKit` client, catalog/definition/version routes — S0 (#372, #373)
- Native chat over agent WebSocket with recorded protocol fixtures — S2 (#375)
- Native agent settings generated from the definition JSON Schema — S5 (#384)
- TestFlight readiness and upload workflow (#382)

### Platform & ops
- Removed dead packages, stale plans, and leftover Hono deps — D1 (#346); Tauri app — D2 (#348); `hareai` SDK — D3 (#349); legacy `apps/web` and old packages — D4
- Bun-native toolchain (`bun check` / `lint` / `fmt` / `test`, Vitest 5 + `@cloudflare/vitest-plugin`) (#343)
- `@hare/data` Drizzle schema, migration `0000`, and D1 checks — F2 (#353)
- Locked down legacy agent tools, public embed chat, and manual D1 migration gate (#342)
- `HARE_ADMIN_USER_IDS` moved to secret (#378); public GitHub OAuth client id set as var (#376)
- Revamp plans & specs: audit/architecture/M1 (#345, #347), SwiftUI (#369), export/import & gallery (#381), json-render (#389), MCP Events & modern MCP (#390), API-first core (#391)

## In progress

Open pull requests:
- **#408** — `K1` spike: `@hare/core` operations and Elysia `/api/v1`, starting with agents (`k1-elysia-spike`)
- **#406** — Reset spend caps at midnight in the org's timezone and show when (`spend-day-timezones`)
- Home dashboard (shadcn `dashboard-01`): balance, today's spend, 30-day chart, agents table
- **#405** — `W7`: Configure and try an agent side by side (`w7-configure-and-chat`)

## Next

From the plan's "Order from here" (`docs/revamp/03-m1-plan.md`), skipping units already merged above (`S2`, `S3`, `S5`, `A12`, `A14`, `W4`):

1. **S4** — APNs push notifications for fired reminders and background replies when no client is connected
2. **H1** — Easy self-host: optional features stay optional (email/password sign-in when no GitHub app, no credit gate in self mode, AI Gateway optional, first user becomes admin, safe defaults for unset vars) and `docs/self-hosting.md` fork-and-deploy guide. Deploy button skipped: it supports one Worker per button, so forking is the path.
3. **K1** — Move business logic into `@hare/core` operations behind one Elysia `/api/v1` + OpenAPI contract
4. **W6** — TanStack DB as the web data layer (collections and live queries over the API), route loaders on `ensureQueryData`, SSR query hydration, and `keepPreviousData` so pages never show spinners
5. **K2** — Hare MCP server (`/mcp`), CLI (`hare`), and TS SDK (`hareai`) over K1's operations registry; OAuth scopes per connection, agents also exposed as MCP servers
6. **A13** — Sub-agents and detached background runs with progress streaming and metered spend
7. **A15** — File and image attachments in chat (R2, org-scoped, vision/text extraction)
8. **A16** — Scheduled recurring tasks on cron in the agent's timezone
9. **X1** — Agent definition export/import (JSON file, capability preview, model swap notice)
10. **A10** — MCP Events (SEP-3415) and generic Standard Webhooks inbound triggers
11. **A11** — Modern MCP client features (elicitation, MCP Tasks, resource subscriptions, structured output, MCP Apps UI)
12. **J1** — Settings UI rendered from one shared `json-render` spec across web and SwiftUI
13. **J2** — Generative UI in chat (`data-hare-ui` parts validated against Hare's catalog)
14. **A9** — AI Gateway catalog models (`anthropic/*`, `openai/*`, `google/*`) + per-org BYOK (envelope-encrypted, per-request key)
15. **B1** — Stripe prepaid credit purchases, idempotent webhooks, and card-on-file gate
16. **T3–T15** — Additional templates as their underlying capabilities land
17. **X2** — Public shared-agent gallery built on X1's export format
18. **D5** — Remove old Cloudflare resources (legacy `hare` Worker)

## Later / ideas

- **Workflows** — Durable multi-step automations. Cloudflare now runs Workflows inside Dynamic Workers (`@cloudflare/dynamic-workflows`), so each agent or org can have its own workflow without a deploy per workflow: steps are durable (`step.do`, sleep, wait for an approval or webhook). Two ways to define them: a JSON definition run by one fixed engine (safe), or agent-written code in a sandboxed Dynamic Worker (powerful). MCP tools and agent turns are the step types.
- **AI-drafted agents** — Generate an agent draft from a natural-language description (paying users only)
- **Stripe billing + free tier** — Prepaid credits via Stripe Checkout and a free tier gated after Stripe (B1)
- **Super admin behind Cloudflare Access** — Isolate platform operator routes behind Cloudflare Access
- **BYO agents (`hare-connect`) & extensions** — User-hosted Workers connecting to Hare identity/apps, and sandboxed Dynamic Worker extensions (`docs/revamp/02-architecture.md`)

## Principles

- Everything doable from every interface (UI, API, MCP, CLI, SDK) via one operations layer (`@hare/core`).
- Lean on specs (MCP, OAuth 2.1, Standard Webhooks) over hand-rolling protocols.
- Settings show the effective value actually sent (for example, `provider-default` when reasoning effort is unsettable).
- Features are on by default; admin switches are kill switches.
- No model calls the user didn't ask for: Hare never spends a user's credits on its own initiative (AI-drafted agents etc. wait for paying users).
- Ship via PR → Workers Builds with manual, gated D1 migrations.
