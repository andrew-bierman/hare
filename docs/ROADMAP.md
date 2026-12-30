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
- Timezone-aware scheduled tasks: recurring prompts the organization owner manages per agent, each run a gated, metered turn — A16 (#452); `schedules.*` limits in the shared settings spec
- Agent version history and rollback: list and read earlier versions, and restore one as a new active version (`listAgentVersions`, `getAgentVersion`, `restoreAgentVersion`) over the API and MCP, with a history view in agent settings

### Voice
- Voice calls in `HareChat` with definition-chosen Workers AI STT and TTS — A8 (#364)
- Voice enabled by default for orgs and agents, with idle call hangup (#395)
- Native voice calls over `agents/voice` protocol v1 — S3 (#385)
- Web: dictation into the composer, read-aloud on replies, and a call that stays up while you move between pages (browser speech APIs, no server cost) (#434)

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
- Chat takes the whole screen; Configure opens in a sheet, and creation keeps the side-by-side setup (#431)
- Deploy resilience: a toast offers Reload when a new version is out, stale chunks and server-function IDs reload once, drafts are saved first; branded not-found, error and pending pages (#432)
- Landing refresh: TestFlight badge, sub-agents, live model catalog (#433)
- Server query cache is sent to the browser, fixing hydration mismatches on every prefetched page (#438)
- Layout test at phone, tablet and desktop widths, and fixes for the overflows it found (#439)

### Native app (iOS/macOS)
- Scaffolded universal SwiftUI app (`apps/hare-apple`) and `HareKit` — S1 (#370)
- Native client contract: OAuth PKCE sign-in, `/api/v1`, real `HareKit` client, catalog/definition/version routes — S0 (#372, #373)
- Native chat over agent WebSocket with recorded protocol fixtures — S2 (#375)
- Native agent settings generated from the definition JSON Schema — S5 (#384)
- TestFlight readiness and upload workflow (#382)

### Platform & ops
- Removed dead packages, stale plans, and leftover Hono deps — D1 (#346); Tauri app — D2 (#348); `hareai` SDK — D3 (#349); legacy `apps/web` and old packages — D4
- `@hare/core` operations layer behind one Elysia `/api/v1` + OpenAPI contract, with agents, members and invites, settings and versions, usage and platform admin, connect token, me, landing and sign-in config all as operations; no `createServerFn` left in `hare-web` — K1 (#408, #428, #429, #430, #440); easy self-host basics — H1 (#425)
- Read-only MCP server at `/mcp` generated from the `@hare/core` `operations` registry via `createMcpHandler` (`docs/mcp.md`) — K2 slice 1
- Quality ratchet: strict lint with inline suppressions ignored, `check:conventions` (server-function ban, model ids from the catalog, import boundaries, browser-safe kit imports, E2E hygiene), a client-bundle leak check, and an E2E guard that fails on hydration and console errors (#438)
- AGPL-3.0-or-later (#420); README with screenshots and `docs/development.md`; Biome replaced by Bun lint/fmt (#427)
- Bun-native toolchain (`bun check` / `lint` / `fmt` / `test`, Vitest 5 + `@cloudflare/vitest-plugin`) (#343)
- `@hare/data` Drizzle schema, migration `0000`, and D1 checks — F2 (#353)
- Locked down legacy agent tools, public embed chat, and manual D1 migration gate (#342)
- `HARE_ADMIN_USER_IDS` moved to secret (#378); public GitHub OAuth client id set as var (#376)
- Revamp plans & specs: audit/architecture/M1 (#345, #347), SwiftUI (#369), export/import & gallery (#381), json-render (#389), MCP Events & modern MCP (#390), API-first core (#391)

## In progress

- **#435** — Run dev servers under portless (waiting on a decision: port-443 proxy, local CA, OAuth callback)
- **D5** — Delete the legacy `hare` Worker (manual, after confirming nothing points at it)

## Next

From the plan's "Order from here" (`docs/revamp/03-m1-plan.md`), skipping units already merged above (`S2`, `S3`, `S5`, `A12`, `A14`, `A16`, `W4`):

1. **S4** — APNs push notifications for fired reminders and background replies when no client is connected
2. **W6** — TanStack DB as the web data layer (collections and live queries over the API), route loaders on `ensureQueryData`, and `keepPreviousData` so pages never show spinners
3. **V1** — Voice on real devices: test and polish call mode (non-blocking call bar, interruptions, wake lock, audio routing), decide mp3 vs pcm16 for replies, and offer higher-quality server-side STT/TTS for paying users
4. **K2 slice 2** — OAuth scopes and `/.well-known/oauth-protected-resource` for `/mcp`, mutating operations, per-agent MCP servers, CLI (`hare`), and TS SDK (`hareai`)
5. **A13** — Sub-agents and detached background runs with progress streaming and metered spend
6. **A15** — File and image attachments in chat (R2, org-scoped, vision/text extraction)
7. **X1** — Agent definition export/import (JSON file, capability preview, model swap notice)
8. **A10** — MCP Events (SEP-3415) and generic Standard Webhooks inbound triggers
9. **A11** — Modern MCP client features (elicitation, MCP Tasks, resource subscriptions, structured output, MCP Apps UI)
10. **J1** — Settings UI rendered from one shared `json-render` spec across web and SwiftUI
11. **J2** — Generative UI in chat (`data-hare-ui` parts validated against Hare's catalog)
12. **A9** — AI Gateway catalog models (`anthropic/*`, `openai/*`, `google/*`) + per-org BYOK (envelope-encrypted, per-request key)
13. **B1** — Stripe prepaid credit purchases, idempotent webhooks, and card-on-file gate
14. **T3–T15** — Additional templates as their underlying capabilities land
15. **X2** — Public shared-agent gallery built on X1's export format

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
