# Hare revamp 03: M1 plan ("hare is up")

Status: plan, 2026-12-20. It builds on `01-audit.md` and `02-architecture.md` and records the decisions Andrew
made after them. Where this doc and 02 disagree, this doc wins for M1.

## M1 in one paragraph

A person signs in with GitHub and gets a personal org; they can also create more orgs. An org admin creates a
hosted chat agent from one template, picks its model from the live catalog, and chats with it on the web (AI
Elements). The agent is Tern's core, generalized per tenant: role and memory blocks, compaction keyed off reported
tokens, tool search over web search, web fetch and reminders, MCP servers with OAuth, and optional voice. Every
model call goes through the named AI Gateway with tenant tags. Each call is charged to the org's ledger, which
holds credits an admin grants, and caps stop spend. Two Workers deploy through Workers Builds:
`hare.biermancollective.com` (web) and `hare-agents.biermancollective.com` (agents).

**Exit criterion:** Andrew signs in on the production hostnames, creates an org and an agent, and chats by text,
with an MCP server attached over OAuth. A reminder fires and lands in the thread. The usage page shows every turn
debited. With a zero balance or a reached cap, the next turn is refused with a notice.

## Changes since 02

| Topic | 02 said | M1 does | Why |
|---|---|---|---|
| Tenancy | tenant = user, org plugin deferred | Better Auth `organization` plugin from day one. Each user gets a personal org on sign-up | Andrew's decision. The plugin ships members, roles, invitations and the active org on the session |
| BYO agents, web push | in M1 | out (M2) | M1 is hosted agents only |
| Publish fan-out | Queue fan-out to live DOs | The DO reads `agents.active_version_id` from D1 once per turn and caches the definition by version id | Simpler and self-healing. It costs one D1 read per turn |
| Ledger | `HareLedger` DO with reserve/hold | D1 `ledger_entries` plus a balance row, updated in one `db.batch`. Turns are gated before they start and charged per step | Fewer moving parts, and the web reads it directly. Overdraft is bounded to one turn plus the gateway Policy backstop. See decision 2 |
| Config UI | generated from JSON Schema | A TanStack Form laid out by hand, validated by the zod definition | One template does not justify a form generator |
| Web API | Elysia or Hono | TanStack Start server functions, with Better Auth mounted at `/api/auth/*` | TanStack for everything. No second router |
| D1 | reshape `hare-db` in place | A fresh D1 database `hare` for new hare. Old `hare-db` is left alone, then exported and deleted at cutover | No `DROP` migrations against a live DB, and no 37-table data copy. See decision 1 |

## Code bar

- Libraries do the work: TanStack (Start, Router, Query, Form, Table, Pacer), shadcn/ui and AI Elements for every
  web screen, Drizzle for D1, Better Auth for identity, jose for JWTs, and the Agents SDK for everything an agent
  does. Bundle size does not matter. No hand-rolled infrastructure that a library already provides, and no custom
  abstraction layers (no plugin registry, no repository classes, no API client wrapper).
- Tern's footgun fixes become plain exported functions (§5). `HareChat` reads the definition and calls them. There
  is no framework around them.
- Copy and adapt from Tern (`~/Code/tern/src`) and openmemory (`~/Code/openmemory`) instead of rewriting (§8).
  openmemory is Andrew's own repo under AGPL, so copying into hare is fine. Note the source in each PR.

## 1. Layout

New code goes in new directories next to the old app. The old app keeps building and deploying until cutover, and
then it is deleted wholesale (D4).

```
apps/
  hare-web/          NEW  TanStack Start on Workers: UI, server functions, Better Auth (+ JWKS)
  hare-agents/       NEW  Worker: routeAgentRequest + HareChat DO (withVoice(Think)), cron for model catalog
  web/               OLD  deleted in D4
packages/
  definition/        NEW  @hare/definition: zod AgentDefinition v1, the template, resolve(), model-id types
  kit/               NEW  @hare/kit: Tern helpers as plain functions (catalog, spend math, history, search,
                          redact, speakable, tool search, tool-result cap, reminders, compaction trigger)
  data/              NEW  @hare/data: Drizzle schema, migrations, ledger and registry queries (shared by both Workers)
  agent, api, app, auth, checks, config, db, email, testing, tools, types, ui   OLD  deleted in D4
```

- **Pins.** The new workspaces pin `agents@0.37.1`, `@cloudflare/think@0.26.0`, `ai@7`, `better-auth@1.6.x` and
  Vite 8 directly, not through `catalog:`. The old packages still need `agents@0.3`/`ai@6`. F1 adds the new
  workspaces to an exception list in `scripts/check-catalog.ts`. D4 moves the pins into the catalog and deletes
  the exception.
- **Tests.** The root `vitest.config.ts` gains `test.projects` entries for each new workspace. Each new app has its
  own `vitest.config.ts` with `cloudflareTest({ wrangler: { configPath: "test/wrangler.jsonc" } })` and
  `maxWorkers: 3`, as Tern does. Pure packages test in workerd too.
- **Local dev.** hare-web runs hare-agents as an auxiliary Worker through `@cloudflare/vite-plugin`, so one
  `bun run dev` serves both Workers.
- **Not in M1:** no service binding between the Workers. The browser talks to the agent DO over WebSocket, and
  callables cover per-user state (memory, MCP status, history), as in Tern.

## 2. Data (D1 `hare`, Drizzle)

The schema lives in `packages/data/src/schema.ts`, and migrations in `packages/data/migrations` (drizzle-kit
generate). Both wrangler configs bind `DB` with `migrations_dir` pointing there.

| Table | Columns (abridged) | Notes |
|---|---|---|
| `user`, `session`, `account`, `verification` | Better Auth core, plus admin-plugin fields (`role`, `banned`, …) | Generated with `@better-auth/cli generate` |
| `organization`, `member`, `invitation` | organization plugin | `member.role`: owner/admin/member |
| `jwks` | jwt plugin | hare-agents reads this table to verify connect tokens |
| `agents` | `id`, `organization_id`, `name`, `template_id`, `host` (`chat`), `active_version_id`, `status` (`active`/`suspended`), `created_by`, timestamps | Registry row |
| `agent_versions` | `id`, `agent_id`, `number`, `schema` (`hare.agent/v1`), `definition` JSON, `created_by`, `created_at` | Immutable. Every save is a new version |
| `org_billing` | `organization_id` PK, `balance_micro_usd`, `daily_cap_micro_usd`, `markup_bps`, `voice_enabled`, `status` | One row per org, created with the org |
| `ledger_entries` | `id`, `organization_id`, `kind` (`grant`/`charge`/`adjust`), `micro_usd`, `ref` UNIQUE, `agent_id`, `user_id`, `turn_id`, `meter` (`tokens`/`web_search`/`voice_sec`/`compaction`), `model` (the model that actually answered), `fallback` bool, `cost_source` (`catalog`/`gateway`), `gateway_log_id`, `qty` JSON, `created_by`, `at` | `ref` makes charges idempotent (`{turnId}:{step}`). Indexes on (`organization_id`, `at`) and (`agent_id`, `at`) |
| `model_catalog` | `id` PK, `kind` (`chat`/`tts`/`stt`), `source` (`workers-ai`/`gateway`), `label`, `price` JSON (nullable), `context_window`, `function_calling`, `efforts` JSON, `voices` JSON (TTS speakers), `deprecation_date`, `fetched_at` | Refreshed by the hare-agents cron. It is the only source for every picker |

No conversations table: DO names are deterministic (`{agentId}.{userId}`).

### Manual migration gate

1. Migrations are additive (expand only) in M1. A migration that drops or rewrites data needs Andrew's sign-off in
   the PR.
2. CI runs `db:check` (generated SQL matches the schema, no data statements) and `db:sql-ratchet` (no raw SQL
   outside allowed files). Both are adapted from openmemory.
3. Applying migrations to remote D1 is manual: `.github/workflows/db-migrate.yml` (`workflow_dispatch`, already
   manual since #342) is repointed to `hare`. Before it applies, it verifies a D1 Time Travel recovery point, as
   openmemory's `apply-d1-migrations-remote.sh` does. The script refuses to run outside Actions without a
   break-glass variable.
4. **Deploy gate.** Each Workers Builds deploy command first runs `scripts/check-pending-migrations.sh` (`wrangler
   d1 migrations list hare --remote`). If any migration is unapplied, the deploy fails. Andrew dispatches the
   migrate workflow, then retries the build. Code never runs against a schema that hasn't been migrated, and
   nothing migrates by itself.

## 3. Agent definition v1 (`@hare/definition`)

This schema covers only M1's knobs. Later fields (schedules, events, extension, channels, task host) arrive as
additive optional fields under the same `schema` literal. A breaking change means `hare.agent/v2` plus a pure
migrate-on-read function.

```ts
import type { CloudflareLanguageModelId } from 'agents/models/ai-sdk'
import { z } from 'zod'
import { REASONING_EFFORTS, VOICE_TURN_INSTRUCTIONS, isModelId, isTimeZone } from '@hare/kit'

// Typed: "@cf/…" Workers AI ids or "<author>/<model>" gateway catalog ids. Whether the platform
// offers the model (in model_catalog, priced, not deprecated) is checked on save, not here.
const ModelId = z.custom<CloudflareLanguageModelId>((v) => typeof v === 'string' && isModelId(v), 'Not a model id')
const tokens = (min: number, max: number, dflt: number) => z.number().int().min(min).max(max).default(dflt)

export const AgentDefinitionV1 = z.object({
  schema: z.literal('hare.agent/v1'),
  host: z.literal('chat'),
  name: z.string().min(1).max(80),
  description: z.string().max(500).default(''),
  model: z.object({
    id: ModelId,
    fallbackId: ModelId,                                   // compaction summaries + automatic fallback (createAI `fallback`)
    // 'provider-default' is explicit: the UI shows it as such, never as "no reasoning" (lesson 1)
    reasoningEffort: z.enum([...REASONING_EFFORTS, 'provider-default']).default('provider-default'),
    requestTimeoutMs: z.number().int().min(10_000).max(300_000).default(60_000), // then fall back (lesson 4)
    sessionAffinity: z.boolean().default(true),            // helper: prefix-cache reuse on Workers AI
  }),
  instructions: z.string().max(32_000),                    // read-only "role" context block
  memory: z.object({ enabled: z.boolean().default(true), maxTokens: tokens(100, 16_000, 4_000) }),
  blocks: z.array(z.object({
    label: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
    description: z.string().max(200),
    maxTokens: tokens(100, 8_000, 1_000),
    writable: z.boolean().default(true),
    initial: z.string().max(8_000).default(''),
  })).max(4).default([]),
  session: z.object({
    compactAfterTokens: tokens(4_000, 2_000_000, 80_000),
    keepRecentTokens: tokens(1_000, 1_000_000, 20_000),
    trigger: z.enum(['reported', 'estimate']).default('reported'), // helper: compaction from reported tokens
    overflowGuardTokens: z.number().int().refine((n) => n === 0 || (n >= 8_000 && n <= 2_000_000)).default(100_000),
  }).refine((s) => s.keepRecentTokens < s.compactAfterTokens, 'Keep fewer recent tokens than the compaction trigger'),
  loop: z.object({
    maxSteps: z.number().int().min(1).max(25).default(10),
    stallTimeoutMs: z.number().int().min(10_000).max(300_000).default(120_000),
    messageConcurrency: z.enum(['queue', 'latest', 'merge', 'debounce']).default('queue'), // Think (lesson 6)
  }),
  tools: z.object({
    toolSearch: z.boolean().default(true),
    webSearch: z.boolean().default(true),
    webFetch: z.boolean().default(true),
    reminders: z.boolean().default(true),
    historySearch: z.boolean().default(true),
    workspace: z.boolean().default(false),
    maxResultChars: tokens(500, 64_000, 8_000),             // helper: tool-result cap
  }),
  mcp: z.object({
    servers: z.array(z.object({
      name: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
      url: z.url({ protocol: /^https$/ }),                  // host checks (no IPs, no hare hosts) on save
    })).max(10).default([]),
    connectTimeoutMs: z.number().int().min(0).max(15_000).default(5_000),
  }),
  voice: z.object({
    enabled: z.boolean().default(false),                    // also needs org_billing.voice_enabled
    // Ids from model_catalog (kind stt/tts), checked on save; no hardcoded lists (lesson 5)
    stt: z.object({ model: z.string() }),
    tts: z.object({ model: z.string(), speaker: z.string() }), // aura-1, aura-2-en/es, elevenlabs/*, inworld/tts-2, …
    keyterms: z.array(z.string().min(1).max(50)).max(100).default([]),
    minTranscriptChars: z.number().int().min(0).max(50).default(2),
    plainSpeech: z.boolean().default(true),                 // helper: speakable()
    turnInstructions: z.string().max(2_000).default(VOICE_TURN_INSTRUCTIONS),
  }),
  limits: z.object({ dailyCapUsd: z.number().min(0).max(1_000).default(5) }),
  timezone: z.string().refine(isTimeZone).default('UTC'),
})
export type AgentDefinition = z.infer<typeof AgentDefinitionV1>
```

- **The one template.** `assistant` is a general personal assistant. Its instructions are Tern's role with the
  personal parts removed, plus the tone of the old `general-assistant` template (`packages/config/src/templates.ts`).
  Its default model is the cheapest priced tool-calling Workers AI model, with fallback Gemma.
  `resolve(template, overrides)` deep-merges the overrides and parses the result. Locked paths wait for a second
  template.
- **Withheld (set by hare, never in the definition):**
  - the gateway id and its metadata;
  - `getAIBinding`, provider keys, and `LanguageModel` objects;
  - `hookTimeout`, `chatRecovery`, `hydrationByteBudget`;
  - `extensionLoader`, `LOADER`/`BROWSER`, routes, compat flags, DO classes, and raw `env`.
- **Clamps.** `maxSteps` and the caps are clamped to platform maxima at runtime, as well as in the schema.

## 4. Auth and routing

- **Better Auth 1.6 in hare-web.**
  - The setup copies openmemory `apps/api/src/better-auth.ts`: `better-auth/minimal`, the drizzle adapter on D1,
    `trustedOrigins`, cookie attributes, and `accountLinking`.
  - Its plugins are GitHub only, `organization`, `admin`, and `jwt`.
  - The passwordless and oauthProvider parts are left out of M1. oauthProvider returns in M2 (native PKCE) and M3
    (MCP-server OAuth); openmemory's config is the template for both.
  - A `databaseHooks.user.create.after` hook creates the personal org and its `org_billing` row.
- **Org model.**
  - Owner and admin create and edit agents. Every member can chat, and each member gets their own thread.
  - The org pays for all of it.
  - Platform admin is Better Auth `admin` role `admin`. That role grants credits and suspends.
- **Connect token.**
  1. The server function `connectToken({ agentId })` checks that the user is a member, that the agent and org are
     active, and that the balance is positive.
  2. It signs a JWT through the jwt plugin with claims `{ sub, oid, aid, cls: 'hare-chat', do: '{aid}.{sub}',
     exp: 5m }` **[verify: `auth.api.signJWT` with a custom payload in 1.6; else jose with the plugin's key]**.
  3. The client sends it as `?hare_token=` and fetches a fresh one on reconnect.
- **hare-agents.**
  - `routeAgentRequest` uses `onBeforeConnect`/`onBeforeRequest` to verify the token. The verification copies
    openmemory's `readJwks` (`apps/api/src/mcp.ts`), which reads the `jwks` table from the shared D1, so there is
    no HTTP hop.
  - The resolved `{className, name}` must equal `cls`/`do`. The `Origin` must be hare-web.
  - The hook strips client-sent `x-hare-*` headers and sets `x-hare-user`/`x-hare-org` for the DO.
  - The MCP OAuth callback path is the one unauthenticated route. The SDK validates its `state`.

## 5. HareChat and the Tern helpers

`HareChat extends withVoice(Think)` lives in `apps/hare-agents/src/hare-chat.ts`. Each Think hook reads the
cached definition:

| Hook | From |
|---|---|
| `getModel()` | `def.model.id` as a **string** **[verify: Think 0.26 accepts a string id; else `createAI` with gateway metadata]**. It gets the effective reasoning effort, `requestTimeoutMs`, and `fallback: [def.model.fallbackId]` through `createAI` options (lessons 2 and 4) |
| `getGateway()` | `{ id: env.AI_GATEWAY_ID, metadata: { org, agent, user, turn, env } }`. The gateway is always named, never `default` |
| `configureContext()` | `role` (instructions, read-only), `memory`, and `blocks` |
| `configureSession()` | Tern's `createCompactFunction` on `fallbackId`, with `compactAfter` |
| `beforeTurn()` | Reloads the definition if the version changed; runs the ledger gate (§6); builds turn tools (tool search, cap); sets effort and affinity in `providerOptions` |
| `onStepEnd()` | Charges the ledger; marks compaction due from reported input tokens |
| `onChatResponse()` | Finalizes the DO turn row; compacts if due |
| `onCallStart()` | Rejects the call unless `def.voice.enabled` and `org_billing.voice_enabled` are both set |

Tern's footgun fixes become helpers in `@hare/kit`, switched by definition keys:

| Tern footgun | Helper (from `tern/src/agent/…`) | Config key | Default |
|---|---|---|---|
| Tool output bloats context | `capToolResult` (`tern.ts`) | `tools.maxResultChars` | 8000 |
| Char/4 compaction trigger never fires | `compactionDue(usage, def)` (`tern.ts` `onStepEnd`) | `session.trigger` | `reported` |
| Long, changing tool lists defeat prefix caching | `createToolSearchTools` (`tools.ts`) | `tools.toolSearch` | on |
| Cache misses across replicas | session affinity (`tern.ts` `beforeTurn`) | `model.sessionAffinity` | on |
| Workspace tools noise in the prompt | drop the capability line (`tern.ts` `#turnTools`) | `tools.workspace` | off |
| Markdown and emoji read aloud | `speakable` (`voice-bridge.ts`) | `voice.plainSpeech` | on |
| Wordy voice replies | voice channel instructions (`voice-bridge.ts`) | `voice.turnInstructions` | Tern's text |
| Barge-in hangs a spoken turn | `streamTurnText` ends on `onInterrupted` | always on (bug fix) | — |
| Catch-all gateway | named `getGateway` | withheld (platform) | — |
| Unpriced or retiring models | `parseCatalog`, `defaultEffort` (`catalog.ts`) | platform (catalog) | — |

Also ported: `history.ts` (raw history pager), `search.ts` (thread FTS for `search_history`), `redact.ts`, and the
reminder tools from `tern.ts`. Reminders are limited to 10 per DO with a 5-minute minimum interval.

Left in Tern and out of M1: code execution, browser, skills, sub-agents, events intake, and push.

## 6. Spend: ledger, caps, catalog

- **Prices.**
  - Workers AI prices come from `model_catalog`, refreshed daily by the hare-agents cron (Tern's `refreshCatalog`
    writes to D1 instead of DO SQLite).
  - Gateway catalog models (typed `<author>/<model>` ids) are offered too. Their cost is the **gateway-reported cost**
    whenever the catalog has no price **[verify: per-request cost from the response or the logs API by
    `cf-aig-log-id`]**.
  - A step whose cost is not known yet is recorded as a pending charge at the catalog estimate (or the model's
    recent average). It settles to the gateway cost in `onChatResponse`. Caps count pending charges. Nothing is
    ever "unknown" in the ledger (lesson 3).
- **Gate (`beforeTurn`).** The turn is refused if the org or the agent is suspended, if `balance ≤ 0`, if today's
  org spend ≥ the org cap, or if today's agent spend ≥ `limits.dailyCapUsd`.
  - Refusal is a `data-hare-notice` part with fallback text, so the client shows why.
  - Today is computed in the definition's timezone.
- **Charge.** Each step is charged as `cost × markup`. One `db.batch` inserts the entry (idempotent on `ref`) and
  decrements the balance.
  - The meters: `tokens` per step; `compaction` (summary `generateText` usage); `web_search` per call at a flat
    platform price; `voice_sec` at call end.
  - Reminder turns are ordinary turns.
- **DO detail.** Tern's `spend.ts` turn table stays in each DO, for per-turn cost in the chat UI.
- **Backstop.** An AI Gateway Policy on `hare-prod` with a per-`org` daily budget (split by metadata value) and a
  global daily budget. `classifyChatError` treats a budget 429 as fatal, not retryable.
- **Admin.**
  - Grant (a `grant` entry plus the balance in one batch).
  - Set the org cap and markup.
  - Suspend an org or an agent.
  - Toggle voice for an org.

## Lessons from Tern (2026-12-21)

Verified in Tern production. Each lesson is a requirement of the units named, and is cited as L1–L9 in §7.

| # | Lesson | Owner units |
|---|---|---|
| L1 | Settings show what is actually sent and spent, and never imply a default that isn't real. Tern hid the effort picker for models added by id. It looked like "no reasoning" while Gemini thought at its heavy default (40 s–3 min calls, 503s). Every model shows its effective effort, or "provider default" when it can't be set | A1, A4, W3 |
| L2 | Reasoning effort for gateway catalog ids (`google/*`, `anthropic/*`, `openai/*`) must be proven to reach the provider through `createAI` for string ids. This was risk 2; it is now a tested requirement | A4 |
| L3 | With no catalog price, spend comes from the gateway-reported cost, or the ledger and caps undercount. Tern showed "unknown" while the gateway logged 0.5–2.6¢ per Gemini turn | A5 (A3 flags unpriced models) |
| L4 | Model calls get a request timeout and an automatic fallback model through `createAI`'s `fallback`. Tern hung about 3 min on Google 503s, which looked like "messages don't send". The ledger records which model answered | A1, A4, A5 |
| L5 | Everything configurable comes from live catalogs with prices shown, never hardcoded lists: chat models (Workers AI catalog + typed gateway ids in a combobox), TTS model and speakers (aura-1, aura-2-en/es, gateway `elevenlabs/*`, `inworld/tts-2`), STT model, reasoning effort, compaction thresholds, message concurrency | A1, A3, A8, W3 |
| L6 | Message queueing. Think's `messageConcurrency` (queue/latest/merge/debounce) queues on the server by default, but Tern's client blocked sending while busy. Allow sending while a reply runs, show queued messages with cancel, and make concurrency a definition setting | A1, A4, W2 |
| L7 | UI: shadcn components and blocks at defaults for everything that isn't AI Elements. No custom CSS or hand-styled divs, lists or pre blocks. Use Item, Field, Separator, Tabs and the Sidebar/settings blocks, and AI Elements `CodeBlock`/`Tool` | W1–W4 |
| L8 | Basic chat UX is W2 scope, not polish: retry a failed reply, edit and resend, copy, stop, visible error states, draft persistence, mobile layout | W2 |
| L9 | Unified Billing amounts are in cents (the balance and invoice API amounts). A stored BYOK key under alias `default` takes precedence over credits. Label units, and say which credential paid | W4, P1 |

## 7. Units

Each unit is one PR, merged to `main` one at a time. Every PR passes `bun check` and `bun run test`, ships its
tests, and keeps the old app building. Unit IDs:

- `D` delete
- `F` foundation
- `A` agent
- `W` web
- `P` deploy

| Unit | Scope | Tests | Depends on |
|---|---|---|---|
| **D1** 🔥 Dead code | Delete `packages/security`, `packages/docs`, `packages/cli`, `todos/`, `tasks/`, `.ralph-tui/`, stale `docs/plans/*`, and leftover Hono deps. Fix `CLAUDE.md`/`README.md` (Elysia, not Hono, and the revamp pointer) | Existing suite stays green | — |
| **D2** 🔥 Tauri | Delete `apps/tauri`, the `tauri:*`/`build:tauri` scripts, `scripts/sync-tauri-routes.ts`, and the `sync-tauri` check | Existing suite | D1 |
| **D3** 🔥 SDK | Delete `packages/sdk`, `apps/web/content/sdk`, and the docs routes importing `hareai`. Andrew runs `npm deprecate hareai` | Existing suite | D2 |
| **F1** 🏗️ Scaffold | Empty `apps/hare-web` (Start + Tailwind 4 + shadcn init + AI Elements registry) and `apps/hare-agents` (Worker, `HareChat` stub, DO migration `v1`); `packages/{definition,kit,data}` skeletons; pins, check-catalog exception, vitest projects, turbo tasks; auxiliary-worker dev | One workerd smoke test per app; `bun check` green | — |
| **F2** 🗃️ Data | `@hare/data` schema (§2) incl. Better Auth tables generated for the plugins; migration `0000`; `db:check` + `db:sql-ratchet`; `db-migrate.yml` → `hare` with recovery-point check; `scripts/check-pending-migrations.sh` | `applyD1Migrations` in vitest; `ref` uniqueness; `db:check` passes on a clean tree and fails on drift | F1 |
| **A1** 📦 Definition | `@hare/definition` (§3), the `assistant` template, `resolve()`; `effectiveEffort(def, catalog)` → an effort or `provider-default` (L1); `messageConcurrency` (L6); `requestTimeoutMs`/fallback (L4); voice and STT ids from the catalog, no enums (L5) | Defaults parse; bounds; compaction refine; template resolves and round-trips; withheld keys rejected; `effectiveEffort` never returns "none" for a model whose effort is unknown or unsettable (L1) | F1 |
| **A2** 📦 Kit | Port Tern helpers (§5) as plain functions, with Tern's tests and `test/fixtures/workers-ai-models.json` | Ported `catalog`, `spend`, `history`, `search`, `redact`, `voice-bridge`, `tools` tests | F1 |
| **P1** 🚀 Deploy | Workers Builds for both Workers (§9); custom domains; secrets; `hare-prod` gateway + Policy; Unified Billing credits. No BYOK key under alias `default` unless intended, because it takes precedence over credits (L9). Runbook `docs/revamp/runbook.md`. First deploy of the skeletons | Build passes; deploy gate fails with a pending migration, passes after dispatch | F2 |
| **F3** 🔐 Auth + orgs | Better Auth in hare-web (§4); sign-in page; org switcher + create org; personal org + `org_billing` hook; auth middleware for server functions | Sign-up creates personal org and billing row; non-member denied; admin-only guard; JWKS served | F2 |
| **F4** 🔑 Connect token | `connectToken` server function; hare-agents `authorize` hooks; header stripping | Valid token connects; wrong `do`/`cls`, expired, missing, or wrong-origin token gets 403; spoofed `x-hare-*` dropped | F3 |
| **A3** 📈 Catalog | Cron refresh into `model_catalog` for chat, TTS (with speakers: aura-1, aura-2-en/es, gateway `elevenlabs/*`, `inworld/tts-2`) and STT models, with prices (L5); gateway catalog ids **[verify: list endpoint; else typed ids accepted through the combobox and priced by the gateway]**; `offeredModels(kind)` (tool-calling for chat, not deprecated) | Refresh from fixture; failure keeps last good; TTS speakers parsed; unpriced gateway models offered and flagged "priced by gateway" | F2, A2 |
| **A4** 🤖 HareChat core | §5 hooks without tools or voice: definition load per turn, string model + `getGateway` metadata, effective reasoning effort, request timeout + `createAI` `fallback` (L4), `messageConcurrency` (L6), context blocks, compaction, runtime settings, history pager and search callables, suspended refusal | Stub-model chat round-trip (Tern `test/worker.ts` pattern); new version applies next turn; gateway metadata present; **the outgoing request carries `reasoning` for a Workers AI id and for each gateway catalog id prefix (`google/*`, `anthropic/*`, `openai/*`) (L2)**; a hung model times out and the fallback answers (L4); a second message while busy queues; compaction fires from reported usage; suspended agent refused | A1, A2, F4 |
| **A5** 💰 Ledger + caps | §6: gate, per-step charge, compaction charge, notices, DO turn table; gateway-reported cost for unpriced models with pending→settled charges (L3); records the answering model and the fallback flag (L4); `grant`/`setCaps`/`suspend` functions in `@hare/data` | Zero balance blocks the next turn; replayed step charged once; org and agent caps block; markup math; compaction charged; an unpriced gateway turn settles to the gateway cost and is never 0 or "unknown"; pending charges count toward caps; a fallback turn is charged at the fallback model's price | A4, A3 |
| **A6** 🧰 Tools | Definition-driven `#turnTools`: tool search, web search (metered per call), web fetch, reminders (limits), history search, workspace toggle, result cap | Disabled tools unreachable through search; cap applied; reminder fires a turn that is charged; reminder limits enforced; web search charged | A5 |
| **A7** 🔌 MCP + OAuth | Reconcile `def.mcp.servers` per DO (`addMcpServer`/`removeMcpServer`); OAuth callback route; status and connect callables; URL host checks on save; MCP section in settings UI | Tern `test/mcp-server.ts`: tools reachable via search; removed server disconnects; callback allowed, other unauthenticated paths 403; private and hare hosts rejected | A6, W3 |
| **A8** 🎙️ Voice | `onCallStart` gate; STT and TTS model and speaker from the definition, resolved against the catalog including gateway TTS (L5); `speakable` + turn instructions; `voice_sec` charge at the catalog price; voice button in chat | Disabled agent or org rejects the call; transcriber and TTS provider chosen from the definition ids; an unknown speaker is rejected on save; seconds charged once | A5, W2 |
| **W1** 🧱 Web shell | Layout (shadcn Sidebar block), org switcher, agents list (Item), "New agent" (template + name + model combobox from `offeredModels` showing prices, accepting typed gateway ids), server functions with TanStack Query. shadcn components and blocks at defaults; no custom CSS (L7) | Create requires admin role; unoffered model rejected; list scoped to the active org | F3, A1, A3 |
| **W2** 💬 Chat | AI Elements over `useAgentChat` with `hare_token`, reconnect refresh, history pager, tool rows (`Tool`, `CodeBlock`), reasoning, notices, per-turn cost and the model that answered. Sending while a reply runs, with queued messages shown and cancelable (L6). Basic chat UX is in scope (L8): stop, retry a failed reply, edit and resend, copy, visible error states, draft persistence, mobile layout. Port `tern/src/client/chat.tsx`, `tools.tsx` | Token refresh on reconnect; unknown-part fallback renders; send while busy queues and cancel removes; retry and edit resend; draft survives reload; manual smoke on prod, desktop and mobile | W1, A4 |
| **W3** ⚙️ Settings | TanStack Form over `AgentDefinitionV1` sections with shadcn Field, Tabs and Separator (L7). Every picker comes from the live catalog with prices: chat model combobox, fallback, effort, TTS model and speaker, STT model (L5). Every field shows the value actually sent: effective effort or "provider default", never an implied default (L1). Also compaction thresholds and message concurrency. Save creates a version; memory editor through a callable (port `tern/src/client/settings.tsx`) | Save validates and creates an immutable version; member cannot edit; invalid model, speaker or URL rejected server-side; the effort shown equals what A4 sends, for a catalog model, a gateway id and a model with no settable effort | W1, A6 |
| **W4** 💳 Usage + admin | Org usage page (balance, TanStack Table ledger with model, fallback and cost source, today per agent, org cap); admin page (orgs, grant, caps, markup, suspend, voice toggle, and the platform's Unified Billing balance). Every amount is labeled with its unit; Unified Billing API amounts are cents. Each charge shows which credential paid: Unified Billing credits or a stored BYOK key (alias `default` wins) (L9). shadcn components at defaults (L7) | Admin-only functions; grant writes entry + balance; suspend blocks `connectToken`; cents↔micro-USD conversion is tested both ways | W1, A5 |
| **W5** ✉️ Invites (optional) | Org invite by link through the org plugin (no email) | Invitee joins with member role; expired link refused | F3, W1 |
| **D4** 🔥 Retire old hare | After M1 acceptance and Andrew's sign-off, delete `apps/web` and every old package (§1); move pins into the catalog; drop old vitest aliases and e2e job; rewrite `CLAUDE.md`/`README.md` | `bun check` green on new code only | M1 accepted |
| **D5** (Andrew, no PR) | Old Worker `hare` down; export then delete `hare-db`; delete Vectorize `hare-memory`, KV, R2 `hare-storage`; archive Stripe products | — | D4 |

**Critical path:** F1 → F2 → F3 → F4 → A4 → A5 → A6 → W3 → A7.

**Parallel lanes:**

- after F1: A1, A2, D1–D3;
- after F2: P1, A3;
- after A5: W4, A8.

**Audit steps 4–8 are skipped on purpose.** They would refactor old features (workflows, guardrails, deployments,
the tool zoo, billing) inside code that D4 deletes wholesale. The safety items landed in #342.

## 8. Reuse map

| Unit | Copy or adapt from |
|---|---|
| F1 | openmemory `apps/web/vite.config.ts` (Start plugin set), `apps/web/src/router.tsx`, `query-provider.tsx`, `routes/__root.tsx`; `turbo.json`; Tern `vite.config.ts`, `vitest.config.ts`, `components.json`, `src/client/components/{ui,ai-elements}` |
| F2 | openmemory `drizzle.config.ts`, `apps/api/src/db/schema.ts` (auth and `jwks` table shapes), `scripts/check-drizzle-migrations.ts` (`db:check`), `scripts/check-d1-sql-ratchet.ts`, `scripts/apply-d1-migrations-remote.sh`, `check-d1-migration-order.sh`, `check-d1-recovery-point.sh`, `check-d1-recovery-receipt.sh` |
| F3 | openmemory `apps/api/src/better-auth.ts` (factory, adapter, origins, cookies, account linking, `jwt()`); the organization plugin replaces openmemory's `workspace*` tables and `workspace-access.ts` |
| F4 | openmemory `apps/api/src/mcp.ts` (`readJwks` from D1 + JWS verify); Tern `src/server.ts` (route guard shape) |
| A2 | Tern `src/agent/{catalog,spend,history,search,redact,voice-bridge,tools}.ts` and their tests |
| A3 | Tern `catalog.ts` `refreshCatalog`, `test/fixtures/workers-ai-models.json` |
| A4–A8 | Tern `src/agent/tern.ts` (hooks, `#turnTools`, reminders, MCP `addServer`, OAuth page, voice), `test/worker.ts`, `test/helpers.ts`, `test/mcp-server.ts` |
| W1–W4 | Tern `src/client/{chat,settings,tools,voice,search}.tsx`; openmemory `apps/web/src/{dashboard-components,admin-components,team-components}.tsx` for TanStack Table/Query admin and team screens |
| Later (M2/M3) | openmemory `oauthProvider` config, `oauth-grant.ts`, `oauth-connections.ts` (native PKCE, MCP-server OAuth); `passwordless.ts` and send budgets (`sendBudget`) if email sign-in is added |

**Organization plugin over openmemory's workspace tables.** openmemory's tables add a share directory and an audit
log, and M1 needs neither. The plugin brings members, roles, invitations, and the active org on the session with no
tenancy code of ours, which is what "Better Auth makes orgs easy" asks for. If an audit log is needed later (with
the credential vault), it is one table.

## 9. Deploy (Workers Builds)

Two Workers Builds projects on `andrew-bierman/hare`, both with root directory `/`:

| | hare-web | hare-agents |
|---|---|---|
| Build | `bun install --frozen-lockfile && bun run --filter hare-web build` | `bun install --frozen-lockfile` |
| Deploy (main) | `scripts/check-pending-migrations.sh && bun run --cwd apps/hare-web deploy` | `scripts/check-pending-migrations.sh && bunx wrangler deploy -c apps/hare-agents/wrangler.jsonc` |
| Non-main branches | `wrangler versions upload` (preview URLs) | No builds (DO Workers have no preview URLs) |
| Watch paths | `apps/hare-web/**`, `packages/{definition,data,kit}/**`, `bun.lock` | `apps/hare-agents/**`, `packages/{definition,data,kit}/**`, `bun.lock` |
| Domain | `hare.biermancollective.com` | `hare-agents.biermancollective.com` |

Andrew's dashboard steps, which are not code:

- Create D1 `hare`.
- Connect both Workers Builds projects, with build variables `BUN_VERSION=1.5.x` **[verify the image honors it]**.
- Set secrets: `BETTER_AUTH_SECRET`, `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET` (a new GitHub OAuth app for the new
  hostname), and `AI_GATEWAY_ID=hare-prod`.
- Create the `hare-prod` gateway: metadata logging on, payload logging off, caching off, and the Policy budgets.

hare-agents keeps the default DO code-update behavior. Gradual deploys come after M1.

## 10. Risks

1. **Think is experimental and its storage is forward-only.** Pin exact versions. A Think bump is its own PR,
   tested with the stub-model suite before deploy. Rollback means fix-forward.
2. **Unverified SDK paths:** a string `getModel` with `getGateway` metadata, reasoning effort for string ids (a
   tested A4 requirement, L2), how the gateway reports per-request cost (A5, L3), and jwt-plugin custom claims. A4,
   A5 and F4 prove each one first, and the fallbacks are named in §4/§5/§6.
3. **Unmetered spend:** compaction, web search, voice, and reminder loops. Each has a meter or limit in A5/A6/A8.
   The gateway Policy is the hard backstop. Overdraft is at most one turn per DO.
4. **Lockfile and catalog churn** while two dependency worlds coexist. Mitigations: direct pins plus the exception
   list, PRs merged one at a time, and rebase before merge.
5. **MCP OAuth and SSRF.** The callback route is the only unauthenticated path. User-supplied MCP URLs are
   https-only, with IP literals, `*.biermancollective.com` and Cloudflare API hosts rejected.
6. **A fresh D1 leaves any real old users behind.** Before D4, Andrew runs a read-only count on `hare-db` (users,
   `creditsBalance > 0`, Stripe payments). Owed balances get a manual grant or a refund.
7. **A Workers Builds monorepo with bun 1.5** may need build image settings. P1 proves it on the skeletons before
   any feature lands.

## 11. Out of scope for M1

- Native apps (SwiftUI, CarPlay, widgets) and APNs/web push.
- The BYO-agent tier (`hare-connect`) and the agent directory.
- Extensions (Dynamic Workers), code execution, browser, skills, and sub-agents.
- Stripe, purchases, and the free tier.
- The no-code builder and more than one template.
- The task host, webhooks and events intake, messenger channels, and the credential vault.
- MCP server exposure (`createMcpHandler`) and the OAuth provider for third-party clients.
- Multi-thread conversations, version rollback UI, gradual deploys, and the upgrade sweeper.
- Per-tenant analytics (Tail Worker/AE), nightly gateway reconcile, and email.

## 12. Open decisions for Andrew

1. **A fresh D1 `hare` plus new hostnames**, with old hare left running until D4 (recommended), or migrating the old
   `hare-db` in place.
2. **A D1 ledger with charge-after-step** (overdraft ≤ one turn, recommended for M1), or 02's `HareLedger` DO with
   reserve/hold.
3. **Markup and default model.** Every live catalog model is offered (L5), gateway ones priced by the gateway.
   Which markup (e.g. 1.25×), which default and fallback models, and should any gateway authors be hidden at
   launch?
4. **Who chats with an org's agent.** All members, each with their own thread and the org paying (recommended), or
   owner and admins only. Also, is W5 (invite links) in M1?
5. **Voice in M1** behind the admin org flag with `voice_sec` metering (A8), or moved to M2 with native.
