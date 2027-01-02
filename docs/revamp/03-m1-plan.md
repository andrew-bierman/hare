# Hare revamp 03: M1 plan ("hare is up")

Status: plan, 2026-12-20; decisions recorded 2026-12-21 (§12). It builds on `01-audit.md` and
`02-architecture.md` and records the decisions Andrew made after them. Where this doc and 02 disagree, this doc wins
for M1. Templates are planned in `04-templates.md`.

## M1 in one paragraph

A person signs in with GitHub and gets a personal org; they can also create more orgs. An org admin creates a
hosted chat agent from a template (the `assistant` plus the cheap templates M1's capabilities already cover, see
`04-templates.md`), picks its model from the live Workers AI catalog, and chats with it on the web (AI Elements) and in the
native SwiftUI app on iPhone, iPad and Mac (§6b).
Every org member can chat with the org's agents, each in their own thread. The agent is Tern's core, generalized per tenant: role and memory blocks, compaction keyed off reported
tokens, tool search over web search, web fetch and reminders, MCP servers with OAuth, and metered voice. Every
model call goes through the named AI Gateway with tenant tags. Each step is charged to the org's append-only ledger,
which holds credits an admin grants, and caps stop spend. Two Workers deploy through Workers Builds:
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
| Ledger | `HareLedger` DO with reserve/hold | D1 append-only `ledger_entries` plus a derived, checked balance row, updated in one `db.batch`. Turns are gated before they start and before each step, and charged after each step | Fewer moving parts, and the web reads it directly. D1 already serializes writes, so a per-org DO adds nothing. Overdraft is at most one step per in-flight turn, plus the gateway Policy backstop. Decision 2 |
| Models | Workers AI and gateway catalog | Workers AI only at launch. Gateway catalog models and per-org BYOK arrive together in A9, after A5 | Decision 3 |
| Templates | one template (`assistant`) | `assistant` plus every template M1's capabilities already cover; the rest are queued as T units behind the capability they need | Andrew: "pretty much everything buildable on CF agents via their templates we need to have ready to go". `04-templates.md` |
| Config UI | generated from JSON Schema | A TanStack Form laid out by hand, validated by the zod definition | One template does not justify a form generator |
| Web API | Elysia or Hono | TanStack Start server functions, with Better Auth mounted at `/api/auth/*` | TanStack for everything. No second router |
| D1 | reshape `hare-db` in place | Keep the one D1 database `hare-db` (same name, binding `DB`) and **reset it cleanly**: bookmark and export, take the old Worker down, drop every old table, apply the new migration `0000` (unit R1). No data is migrated | Production holds no one to carry over (6 email/password test or one-visit users, no credits, no Stripe customers), and the old Better Auth tables share names with the new ones, so coexisting is worse than a reset. Decision 1 |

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

New code goes in new directories next to the old app. The old app keeps building in CI until it is deleted
wholesale (D4), but its Worker is taken down at the `hare-db` reset (R1), because it cannot run on the new schema.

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
- **How the browser reaches hare-agents (decided in F4).** hare-web's entry (`apps/web/src/server.ts`) passes
  `/agents/*` to hare-agents over a service binding (`HARE_AGENTS`), so the browser opens the agent WebSocket on
  hare-web's own origin. The same path works in `vite dev`, where the binding resolves to the auxiliary Worker and
  nothing else can reach it, and in prod, where no second hostname, CORS or cookie scope is needed. The hop adds no
  trust: hare-agents verifies the connect token itself. hare-agents must be deployed before the first hare-web
  deploy that carries the binding. Per-user state still goes over the socket as callables, as in Tern.

## 2. Data (D1 `hare-db`, Drizzle)

The schema lives in `packages/data/src/schema.ts`, and migrations in `packages/data/migrations` (drizzle-kit
generate). Both wrangler configs bind `DB` with `migrations_dir` pointing there.

| Table | Columns (abridged) | Notes |
|---|---|---|
| `user`, `session`, `account`, `verification` | Better Auth core, plus admin-plugin fields (`role`, `banned`, …) | Generated with `@better-auth/cli generate` |
| `organization`, `member`, `invitation` | organization plugin | `member.role`: owner/admin/member |
| `jwks` | jwt plugin | hare-agents reads this table to verify connect tokens |
| `agents` | `id`, `organization_id`, `name`, `template_id`, `host` (`chat`), `active_version_id`, `status` (`active`/`suspended`), `created_by`, timestamps | Registry row |
| `agent_versions` | `id`, `agent_id`, `number`, `schema` (`hare.agent/v1`), `definition` JSON, `created_by`, `created_at` | Immutable. Every save is a new version |
| `org_billing` | `organization_id` PK, `balance_micro_usd` INTEGER, `daily_cap_micro_usd` INTEGER, `markup_bps` INTEGER (12 500 = 1.25×), `voice_enabled`, `status` | One row per org, created with the org. The balance is a cache of `Σ ledger_entries.micro_usd`, written only in the same batch as an entry, and checked by reconciliation (§6) |
| `ledger_entries` | `id`, `organization_id`, `kind` (`grant`/`charge`/`adjust`), `micro_usd` INTEGER signed (grants +, charges −), `base_micro_usd` INTEGER (cost before markup), `ref` UNIQUE, `agent_id`, `user_id`, `turn_id`, `step`, `meter` (`tokens`/`web_search`/`voice_sec`/`compaction`, later `byok_fee`), `model` (the model that actually answered), `fallback` bool, `credential` (`credits`, later `byok`), `cost_source` (`catalog`/`gateway`), `gateway_log_id`, `qty` JSON, `adjusts` (entry id, for `adjust`), `created_by`, `at` | Append-only: SQLite triggers `RAISE(ABORT)` on `UPDATE` and `DELETE`, and corrections are `adjust` entries. `ref` is the idempotency key (§6). Indexes on (`organization_id`, `at`) and (`agent_id`, `at`) |
| `reconcile_runs` | `id`, `window_start`, `window_end`, `organization_id`, `ledger_base_micro_usd`, `gateway_micro_usd`, `balance_drift_micro_usd`, `status` (`ok`/`drift`), `at` | One row per org per run of the reconcile cron (§6) |
| `model_catalog` | `id` PK, `kind` (`chat`/`tts`/`stt`), `source` (`workers-ai`; `gateway` from A9), `label`, `price` JSON of integers in micro-USD per million tokens (or per minute/second for voice; nullable), `context_window`, `function_calling`, `efforts` JSON, `voices` JSON (TTS speakers), `deprecation_date`, `fetched_at` | Refreshed by the hare-agents cron. It is the only source for every picker |

No conversations table: DO names are deterministic (`{agentId}.{userId}`).

### Manual migration gate

1. Migrations are additive (expand only) in M1. A migration that drops or rewrites data needs Andrew's sign-off in
   the PR.
2. CI runs `db:check` (generated SQL matches the schema, no data statements) and `db:sql-ratchet` (no raw SQL
   outside allowed files). Both are adapted from openmemory.
3. Applying migrations to remote D1 is automatic on merge: `.github/workflows/db-migrate.yml` runs on every push
   to `main` that changes `packages/data/migrations/**` (it can also be dispatched by hand). It targets
   `hare-db`, and before it applies it verifies a D1 Time Travel recovery point, as openmemory's
   `apply-d1-migrations-remote.sh` does. The script refuses to run outside Actions without a break-glass
   variable. So merging a PR with a migration is what runs it on production.
4. **Deploy gate.** Each Workers Builds deploy command first runs `scripts/check-pending-migrations.sh` (`wrangler
   d1 migrations list hare-db --remote`). If any migration is unapplied, the deploy fails: a build that starts
   before the migrate workflow has finished is retried afterwards. Code never runs against a schema that hasn't
   been migrated.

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

- **Templates.** M1 ships seven definition-only templates from the `@hare/templates` registry (T0–T2,
  `04-templates.md` §3). The first, `assistant`, is a general personal assistant. Its instructions are Tern's role with the
  personal parts removed, plus the tone of the old `general-assistant` template (`packages/config/src/templates.ts`).
  Its default model is the cheapest priced tool-calling Workers AI model, with fallback Gemma.
  `resolve(template, overrides)` deep-merges the overrides, rejects overrides on locked paths, and parses the result.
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
  - The passwordless part is left out of M1. oauthProvider arrives with S0 (native PKCE, §6b) and serves M3
    (MCP-server OAuth) too; openmemory's config is the template for both.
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
  - The resolved `{className, name}` must equal `cls`/`do`. The token's `aud` is `hare-agents` and its `iss` is
    hare-web's origin (`HARE_WEB_ORIGIN` in hare-agents, equal to `BETTER_AUTH_URL`). An `Origin` header, when
    present, must be hare-web; native clients and same-origin GETs send none, so the token is the credential.
  - The hook strips client-sent `x-hare-*` headers and sets `x-hare-user`/`x-hare-org` for the DO.
  - The MCP OAuth callback path is the one unauthenticated route. The SDK validates its `state`.

## 5. HareChat and the Tern helpers

`HareChat extends withVoice(Think)` lives in `apps/agents/src/hare-chat.ts`. Each Think hook reads the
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

Andrew's bar (2026-12-21): charge-after-step is fine, as long as the ledger is tested like money. The design below
follows the usual rules for prepaid credit ledgers (double-entry and payments practice: Stripe's idempotency keys,
append-only journals, integer minor units) cut down to what one D1 database gives for free.

### Money

- Every amount is an **integer in micro-USD** (1 USD = 1 000 000). No floats are stored, summed or compared.
  JavaScript numbers are exact integers up to 2^53, about 9 billion USD in micro-USD, so plain `number` is safe; the
  helpers assert `Number.isSafeInteger` on every result.
- Prices are integers too: micro-USD per million tokens (so `$0.011/M` is `11 000`), per web search call, and per
  voice second. Cost of a step is `ceil(tokens × price / 1 000 000)` per token class, summed.
- Markup is integer basis points: `charge = ceil(base × markup_bps / 10 000)`.
- **Rounding**: one `ceil` per entry, never per token and never on a running total, so hare never undercharges and
  the error is under 1 micro-USD per entry. Shown amounts round half-even only at display time.
- Floats appear only at boundaries and are converted once by parsing the decimal string, not by multiplying a float:
  gateway-reported USD costs (A9) and Unified Billing cents (×10 000, L9).

### Entries and balance

- `ledger_entries` is **append-only** (§2 triggers). Nothing is edited; a mistake is fixed by an `adjust` entry that
  names the entry it corrects.
- The **balance is derived**: `org_billing.balance_micro_usd` is a cache of `Σ micro_usd` for the org. It is written
  only inside the same `db.batch` as the entry that changes it, and the reconcile job asserts the invariant.
- **Idempotency key per step.** `ref = {orgId}:{turnId}:{step}:{meter}` where `turnId` is Think's request id for
  the turn (reminder turns use the schedule id plus fire time). Grants use `grant:{uuid}` minted by the admin form,
  so a double-submitted form grants once.
- **Charge** is one `db.batch` (a D1 batch is a single transaction):

  ```sql
  INSERT INTO ledger_entries (id, ref, organization_id, micro_usd, …) VALUES (:id, :ref, :org, -:amt, …)
    ON CONFLICT (ref) DO NOTHING;
  UPDATE org_billing SET balance_micro_usd = balance_micro_usd - :amt
    WHERE organization_id = :org AND EXISTS (SELECT 1 FROM ledger_entries WHERE id = :id);
  ```

  A replayed step finds its `ref` taken, the insert does nothing, the new `:id` never exists, and the balance is not
  touched. No read-then-write race exists, because both statements run in one transaction.
- **Concurrency.** Every member has their own thread (DO), so one org can have several turns running. D1 runs each
  database in a single writer, and a batch is atomic, so per-org serialization comes free; a `HareLedger` DO would
  add a hop and a second source of truth for nothing.

### Gates and the overdraft bound

- **Turn gate (`beforeTurn`).** Refuse if the org or agent is suspended, `balance ≤ 0`, today's org spend ≥ the org
  cap, or today's agent spend ≥ `limits.dailyCapUsd`. "Today" is computed in the definition's timezone. Refusal is a
  `data-hare-notice` part with fallback text.
- **Step gate.** The loop's stop condition re-reads the balance and caps after each charged step and ends the turn
  with a notice when either is exhausted **[verify: Think 0.26 exposes the AI SDK `stopWhen`/`prepareStep` to
  subclasses; else abort the turn from `onStepEnd`]**.
- **Bound.** A step starts only with a positive balance, so the overdraft is at most **one step per in-flight turn
  in the org**, and each step is bounded by `maxSteps`' per-step token ceiling (context window × input price + max
  output × output price). The AI Gateway Policy per-org daily budget is the hard backstop above that.
- Caps are read from the ledger (`Σ` over today's entries, index on (`organization_id`, `at`)), so a cap and the
  balance can never disagree.

### Meters

- `tokens` per step, priced from `model_catalog`; the entry records the model that answered and the fallback flag
  (L4).
- `compaction` for the summary `generateText` usage.
- `web_search` per call at a flat platform price.
- `voice_sec` at call end (A8), priced per second from the catalog's STT/TTS prices.
- Reminder turns are ordinary turns. Tern's `spend.ts` turn table stays in each DO, for per-turn cost in the chat UI.
- **Workers AI only at launch** (decision 3), so every M1 price comes from the catalog and no charge is ever
  "pending" or "unknown" (L3). Models without a catalog price are not offered. Gateway-priced models, with
  pending→settled charges, arrive in A9.

### Reconciliation

An hourly cron in hare-agents, for each org with entries in the window:

1. **Balance invariant.** `balance_micro_usd = Σ micro_usd`. Any drift is a bug: the run records `drift`, alerts, and
   does not auto-correct.
2. **Gateway check.** Sum `base_micro_usd` of `tokens` and `compaction` entries and compare with AI Gateway's cost for
   the same window grouped by `metadataValue(key: "org")` (GraphQL analytics, as in 02 §8). Drift above
   `max(2 %, 10 000 µ$)` records `drift` and alerts. An admin settles it with an `adjust` entry; nothing is
   auto-adjusted in M1.
3. Each run writes `reconcile_runs` rows, shown on the admin page (W4).

### Backstop and admin

- An AI Gateway Policy on `hare-prod`: per-`org` daily budget (split by metadata value) and a global daily budget.
  `classifyChatError` treats a budget 429 as fatal, not retryable.
- Admin functions in `@hare/data`: grant (entry + balance in one batch), set the org cap and markup, suspend an org or
  agent, toggle voice for an org.

### A5 test list

Every item is a test in A5's PR, in workerd against miniflare D1. A5 is not done until each one passes.

| Area | Test |
|---|---|
| Idempotent replay | The same step charged twice (sequentially, and twice in one `Promise.all`) yields one entry and one decrement. A replayed grant `ref` grants once. A retried `onStepEnd` after a thrown error does not double-charge |
| Concurrent steps | 20 charges for one org from 5 simulated threads in parallel: entries = 20, balance = start − Σ, no lost update. Charges for two orgs in parallel never touch each other's balance |
| Cap boundaries | Spend exactly at the cap refuses; one micro-USD below allows. Org cap and agent cap each block on their own. The day boundary follows the definition's timezone, including a DST change day |
| Overdraft bound | With a balance smaller than one step, the step runs, the balance goes negative by at most that step's cost, and the next step and the next turn are refused. With N threads running, the overdraft is ≤ N steps |
| Rounding | `ceil` per entry: a 1-token step at `$0.011/M` costs 1 µ$, never 0. Markup of 12 500 bps on 3 µ$ is 4 µ$. Every result is a safe integer; a float input throws |
| Append-only | `UPDATE` or `DELETE` on `ledger_entries` aborts. An `adjust` entry corrects a charge and the balance follows |
| Balance invariant | After every test, `balance_micro_usd = Σ micro_usd` per org (a shared `afterEach` helper) |
| Reconciliation job | With gateway costs stubbed at the analytics boundary: equal sums → `ok`; a 5 % gap → `drift` and an alert; a corrupted balance → `drift` on the invariant; a re-run over the same window writes no duplicate rows |
| Gates | Zero balance, suspended org, suspended agent, and each cap refuse with a `data-hare-notice`; a reminder turn is gated and charged like a user turn |
| Meters | Compaction charged; web search charged per call; a fallback turn charged at the fallback model's price with `fallback = true` |
| Property-based (fast-check) | For any sequence of grants, charges, replays and adjusts in any order and interleaving: (1) the balance equals the sum of entries; (2) each `ref` appears at most once; (3) every amount is an integer; (4) the charged total is ≥ the exact rational cost and < it + 1 µ$ per entry; (5) markup is monotonic in base cost; (6) the balance never drops below −(in-flight turns × max step cost) |

## 6a. Gateway models and BYOK (unit A9)

Andrew: "any reason we could not let them BYOK?" No blocker. It comes after A5 for two reasons: a BYOK turn still
has to be metered (the platform fee) and capped, so the ledger has to exist first; and BYOK only matters for the
gateway catalog providers (Anthropic, OpenAI, Google, …), which also wait for A9, because launch is Workers AI only.
Workers AI models (`@cf/…`) are Cloudflare's own and cannot take a customer key.

### Where an org's key can live

| Option | How | Verdict |
|---|---|---|
| A. One gateway per org, key stored on it | Create a gateway per org through the API and store the org's key on it (BYOK "Provider Keys") | **No.** An account has at most 20 gateways (paid plan), and we keep one named gateway per project |
| B. Stored keys on `hare-prod`, one alias per org | Secrets Store secret `hare-prod_{provider}_{orgId}`; requests send `byokAlias` (`cf-aig-byok-alias`) | **No, except maybe for a few large orgs later.** Secrets Store allows 100 secrets in one store per account, so about 100 org keys in total. Cloudflare's docs say the alias header is read only on provider-passthrough requests, and that Unified Billing endpoints consult only the `default` alias, then fall through to credits, so a missing alias could silently bill hare. Hare would also need a Worker token with account-wide Secrets Store write. And a key under `default` would take precedence over credits for every org (L9) |
| C. **Key sent per request (recommended)** | Hare stores the key encrypted and builds the model as an AI SDK provider object (`createAnthropic({ apiKey })`, `createOpenAI`, `createGoogleGenerativeAI`), wrapped as `ai(model, { vendorKey: "request", metadata })`. The request still goes through `hare-prod`, so logs, metadata, Policy budgets and spend limits apply | **Yes.** No per-account limits; one code path. A key on the request comes first in AI Gateway's credential order, so a BYOK turn never falls through to Unified Billing |

### Storage (option C)

- Table `org_provider_keys`: `organization_id`, `provider`, `ciphertext`, `iv`, `last4`, `status`, `created_by`,
  `verified_at`, `rotated_at`. One active key per org and provider.
- Envelope encryption with WebCrypto AES-256-GCM: a random 96-bit IV per row, additional data `{orgId}:{provider}`
  (so a row copied to another org fails to decrypt), under a key-encryption key `BYOK_KEK` held as one Secrets Store
  secret bound to both Workers (a Worker secret works too). The KEK never touches D1. Rotating it re-wraps every row
  in a script.
- Plaintext exists only in hare-web while saving (a test call against the provider, then encrypt) and in `HareChat`
  memory for the turn. It is never returned to a client (the UI shows `last4`), never logged (`redact` patterns for
  `sk-…`, `sk-ant-…`, `AIza…`), never in the definition, and never reachable from extension code.
- Owner and admin can add, test, rotate and delete. Deleting the org deletes its keys.

### Billing

- **Decided (Andrew, PR #576): Hare does not bill usage on an org's own provider key or gateway.** A BYOK step is
  recorded as a ledger entry with meter `byok_fee`, `credential = byok` and zero charge and base, whether or not
  the catalog lists a price for its model; the ledger refuses a non-zero entry with that credential. There is no
  platform fee, floor or rate.
- A turn whose model runs on the org's own key is not gated on the balance or a spend cap (suspension still
  applies). What Hare itself pays for inside such a turn is still gated and charged to credits: web search, voice,
  and a compaction summary on a credits model.
- An org may save any number of providers and gateways, one key per name: the four vendors, or a name of its own
  with a base URL (OpenRouter, LiteLLM, a Cloudflare AI Gateway on its own account, any OpenAI- or
  Anthropic-compatible endpoint). An agent selects one with a `<name>/<model>` model id.
- `vendorKey` belongs to the model it is set on, so a fallback leg without a key (for example Workers AI) is charged
  as an ordinary credits step with `fallback = true`. The UI says which credential paid each step (L9).

### Risks

1. **Key custody.** A D1 leak alone exposes nothing; a D1 leak plus the KEK exposes every key. Mitigations: the KEK
   lives only in Secrets Store, keys are decrypted only in `HareChat`, and nothing renders plaintext.
2. **Silent platform billing** if a key is dropped on the way. Mitigated by option C's credential order and an A9 test
   that a missing or invalid key fails the turn with a notice.
3. **Caps mean different things.** Hare's caps limit fees, not the org's provider bill. The settings page says so,
   and an org can add a gateway spend limit on its own metadata value later.
4. **Support load.** Provider quota and auth errors become `data-hare-notice` parts that name the provider and say
   "your key".
5. **Cross-tenant cache.** Gateway caching stays off on `hare-prod`, so a cached response never crosses orgs.

## 6b. Native app (SwiftUI)

One universal SwiftUI app for iPhone, iPad and Mac from one codebase, in `apps/apple`. Android comes later and
speaks the same contract. Stock SwiftUI at defaults (the native twin of L7): `NavigationSplitView`, `List`, `Form`,
`DisclosureGroup`, system fonts and colors, no custom styling. No webviews; json-render's SwiftUI package is used
only for agent-generated UI, later.

- **Build.** An Xcode project (no XcodeGen or Tuist) with one multiplatform app target and a local Swift package,
  `HareKit` (models, API client, protocol, reducers), which holds the logic and the tests. It builds headless with
  `xcodebuild` for the iOS Simulator and macOS. Signing and team settings stay out of the repo.
- **Auth.** GitHub sign-in through `ASWebAuthenticationSession`: Better Auth `oauthProvider` with a public PKCE
  client `hare-apple` and callback scheme `hare`; hare-web runs the GitHub step. Tokens live in the Keychain. The
  access token is the bearer for `/api/v1`, which issues the same five-minute connect token as `connectToken`.
  Native clients send no `Origin`, which `authorize` already allows. **Verified in S0:** `oauthProvider`
  (`@better-auth/oauth-provider` 1.6.35) tokens are not Better Auth sessions, so `/api/v1` does not use the
  session check. The app passes `resource={BETTER_AUTH_URL}/api/v1` to the token endpoint, gets a JWT access
  token (1 h) plus a refresh token (`offline_access`), and `/api/v1` verifies the JWT against the `jwks` table
  (`aud` must be the API, so a connect token is not a bearer) and refuses banned users. No `bearer` plugin.
  The `hare-apple` client row is written on first `/oauth2/*` use, since migrations carry no data.
- **Contract (S0).** The definition JSON Schema from `agentDefinitionJsonSchema` (draft 2020-12, `input` for the
  settings form, `output` for reads) and `hareSettingsResponse` as JSON Schema. Each changes only with a snapshot
  update.
- **Chat protocol.** `wss://hare-agents…/agents/hare-chat/{aid}.{sub}?hare_token=…`, the frames `useAgentChat`
  uses: `cf_agent_chat_messages` (the stored `UIMessage[]` on connect), `cf_agent_use_chat_request` (`{ id, init:
  { method, body } }`, body as `useAgentChat` sends it), `cf_agent_use_chat_response` (`{ id, body, done, error,
  continuation, messageId, replay }`, body one AI SDK `UIMessageChunk`), `cf_agent_chat_request_cancel`, the stream
  resume frames (`cf_agent_stream_resume_request`/`resuming`/`ack`/`none`), `cf_agent_message_updated`, and `rpc`
  frames for callables (`getSettings`, `cancelQueued`, history, memory, MCP). Pinned to `agents` 0.37.1. Recorded
  fixtures catch a bump that changes them. Unknown frames and parts are kept and shown, never dropped.
- **Voice protocol.** `agents/voice` protocol v1 on a second socket to the same DO: client `hello`, `start_call`
  (`preferred_format`), binary PCM16 mono 16 kHz frames, `start_of_speech`/`end_of_speech`, `interrupt`,
  `text_message`, `end_call`; server `welcome`, `audio_config`, `status`, `transcript*`, binary audio,
  `playback_interrupt`, `metrics`, `completion_outcome`, `error`.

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
tests, and keeps the old app building. Every unit runs the Compound Engineering loop: `ce-work` to build it,
`ce-simplify-code`, then `ce-code-review` with its receipt in the PR body, and `ce-compound` when the unit taught a
lesson worth keeping. Unit IDs:

- `D` delete
- `F` foundation
- `A` agent
- `W` web
- `P` deploy
- `R` production reset
- `T` templates (`04-templates.md`)
- `S` SwiftUI app (§6b)
- `B` billing
- `X` sharing (export, import, gallery)
- `J` JSON-driven UI (json-render)
- `K` core API (one logic layer, every surface thin)

**Priority (Andrew, 2026-12-21).** Auth, agents, every agent feature and a polished UI come first, with the native
app (S0–S5) built alongside them. The ledger and billing (A5, W4), BYOK (A9) and Stripe (B1) come after. The table
is in that order. Until A5 lands, the `hare-prod` gateway Policy budget is the only spend cap, so open sign-up waits
for A5.

| Unit | Scope | Tests | Depends on |
|---|---|---|---|
| **D1** 🔥 Dead code | Delete `packages/security`, `packages/docs`, `packages/cli`, `todos/`, `tasks/`, `.ralph-tui/`, stale `docs/plans/*`, and leftover Hono deps. Fix `CLAUDE.md`/`README.md` (Elysia, not Hono, and the revamp pointer) | Existing suite stays green | — |
| **D2** 🔥 Tauri | Delete `apps/tauri`, the `tauri:*`/`build:tauri` scripts, `scripts/sync-tauri-routes.ts`, and the `sync-tauri` check | Existing suite | D1 |
| **D3** 🔥 SDK | Delete `packages/sdk`, `apps/web/content/sdk`, and the docs routes importing `hareai`. Andrew runs `npm deprecate hareai` | Existing suite | D2 |
| **F1** 🏗️ Scaffold | Empty `apps/web` (Start + Tailwind 4 + shadcn init + AI Elements registry) and `apps/agents` (Worker, `HareChat` stub, DO migration `v1`); `packages/{definition,kit,data}` skeletons; pins, check-catalog exception, vitest projects, turbo tasks; auxiliary-worker dev | One workerd smoke test per app; `bun check` green | — |
| **F2** 🗃️ Data | `@hare/data` schema (§2) incl. Better Auth tables generated for the plugins; migration `0000`; `db:check` + `db:sql-ratchet`; `db-migrate.yml` → the new `migrations_dir` with recovery-point check; `scripts/check-pending-migrations.sh` | `applyD1Migrations` in vitest; `ref` uniqueness; `db:check` passes on a clean tree and fails on drift | F1 |
| **F3** 🔐 Auth + orgs | Better Auth in hare-web (§4); sign-in page; org switcher + create org; personal org + `org_billing` hook; auth middleware for server functions; platform admin bootstrapped through the admin plugin's `adminUserIds` (Andrew signs in with GitHub after R1 and is made admin; nothing is imported) | Sign-up creates personal org and billing row; non-member denied; admin-only guard; JWKS served | F2 |
| **F4** 🔑 Connect token | `connectToken` server function; hare-agents `authorize` hooks; header stripping | Valid token connects; wrong `do`/`cls`, expired, missing, or wrong-origin token gets 403; spoofed `x-hare-*` dropped | F3 |
| **A1** 📦 Definition | `@hare/definition` (§3), the `assistant` template, `resolve()`; `effectiveEffort(def, catalog)` → an effort or `provider-default` (L1); `messageConcurrency` (L6); `requestTimeoutMs`/fallback (L4); voice and STT ids from the catalog, no enums (L5) | Defaults parse; bounds; compaction refine; template resolves and round-trips; withheld keys rejected; `effectiveEffort` never returns "none" for a model whose effort is unknown or unsettable (L1) | F1 |
| **A2** 📦 Kit | Port Tern helpers (§5) as plain functions, with Tern's tests and `test/fixtures/workers-ai-models.json` | Ported `catalog`, `spend`, `history`, `search`, `redact`, `voice-bridge`, `tools` tests | F1 |
| **A3** 📈 Catalog | Cron refresh into `model_catalog` of the **Workers AI** chat, TTS (with speakers: aura-1, aura-2-en/es) and STT models, with integer prices (L5, §6); `offeredModels(kind)` (priced, tool-calling for chat, not deprecated). Gateway catalog models wait for A9 | Refresh from fixture; failure keeps last good; TTS speakers parsed; prices parsed to integers exactly; an unpriced model is not offered | F2, A2 |
| **A4** 🤖 HareChat core | §5 hooks without tools or voice: definition load per turn, string model + `getGateway` metadata, effective reasoning effort, request timeout + `createAI` `fallback` (L4), `messageConcurrency` (L6), context blocks, compaction, runtime settings, history pager and search callables, suspended refusal | Stub-model chat round-trip (Tern `test/worker.ts` pattern); new version applies next turn; gateway metadata present; **the outgoing request carries `reasoning` for each Workers AI model whose catalog lists efforts (L2; gateway prefixes are proved in A9)**; a hung model times out and the fallback answers (L4); a second message while busy queues; compaction fires from reported usage; suspended agent refused | A1, A2, F4 |
| **A6** 🧰 Tools | Definition-driven `#turnTools`: tool search, web search (metered per call), web fetch, reminders (limits), history search, workspace toggle, result cap | Disabled tools unreachable through search; cap applied; reminder fires a turn that is charged; reminder limits enforced; web search charged | A5 |
| **A7** 🔌 MCP + OAuth | Reconcile `def.mcp.servers` per DO (`addMcpServer`/`removeMcpServer`); OAuth callback route; status and connect callables; URL host checks on save; MCP section in settings UI | Tern `test/mcp-server.ts`: tools reachable via search; removed server disconnects; callback allowed, other unauthenticated paths 403; private and hare hosts rejected | A6, W3 |
| **A8** 🎙️ Voice (in M1, metered) | `onCallStart` gate; STT and TTS model and speaker from the definition, resolved against the Workers AI catalog (L5; gateway TTS such as `elevenlabs/*` and `inworld/tts-2` arrives with A9); `speakable` + turn instructions; `voice_sec` charge at the catalog price; voice button in chat | Disabled agent or org rejects the call; transcriber and TTS provider chosen from the definition ids; an unknown speaker is rejected on save; seconds charged once | A5, W2 |
| **T0** 🧩 Template system | `@hare/templates` (`04-templates.md` §2): `Template` type, registry, `LIVE_CAPABILITIES`, locks in `resolve()`, `template_version` on `agents`, `scripts/check-template-coverage.ts` with `templates/upstream.json`; `assistant` moves into the registry; the W1 picker reads it | The registry test file (`04-templates.md` §2, tests 1–5) over every template; a template with a non-live capability is not offered; a new upstream example dir fails the coverage check | A1; W1 builds on it |
| **T1** 🧩 M1 templates, batch 1 | `web-researcher`, `notes`, `planner`, `support` (`04-templates.md` §3) | Registry tests; stub-model turn per template; `planner` reminder fires and is charged; `support` `product` block is read-only to the model | T0, A6 |
| **T2** 🧩 M1 templates, batch 2 | `mcp-connector`, `voice-assistant` | Registry tests; `mcp-connector` setup adds a server through A7 OAuth; `voice-assistant` refuses to unlock `voice.enabled` and its call is gated and metered | T1, A7, A8 |
| **W1** 🧱 Web shell | Layout (shadcn Sidebar block), org switcher, agents list (Item), "New agent" (template picker over the T0 registry + name + model combobox from `offeredModels` showing prices; typed gateway ids arrive with A9), server functions with TanStack Query. shadcn components and blocks at defaults; no custom CSS (L7) | Create requires admin role; unoffered model rejected; list scoped to the active org; only live templates listed | F3, A1, A3, T0 |
| **W2** 💬 Chat | AI Elements over `useAgentChat` with `hare_token`, reconnect refresh, history pager, tool rows (`Tool`, `CodeBlock`), reasoning, notices, per-turn cost and the model that answered. Sending while a reply runs, with queued messages shown and cancelable (L6). Basic chat UX is in scope (L8): stop, retry a failed reply, edit and resend, copy, visible error states, draft persistence, mobile layout. Port `tern/src/client/chat.tsx`, `tools.tsx` | Token refresh on reconnect; unknown-part fallback renders; send while busy queues and cancel removes; retry and edit resend; draft survives reload; manual smoke on prod, desktop and mobile | W1, A4 |
| **W3** ⚙️ Settings | TanStack Form over `AgentDefinitionV1` sections with shadcn Field, Tabs and Separator (L7). Every picker comes from the live catalog with prices: chat model combobox, fallback, effort, TTS model and speaker, STT model (L5). Every field shows the value actually sent: effective effort or "provider default", never an implied default (L1). Also compaction thresholds and message concurrency. Save creates a version; memory editor through a callable (port `tern/src/client/settings.tsx`) | Save validates and creates an immutable version; member cannot edit; invalid model, speaker or URL rejected server-side; the effort shown equals what A4 sends, for a catalog model and a model with no settable effort (gateway ids in A9) | W1, A6 |
| **W5** ✉️ Invites (low priority, last) | Org invite by link through the org plugin (no email) | Invitee joins with member role; expired link refused | F3, W1; scheduled after every other M1 unit |
| **W7** 🪟 Configure and try side by side | Agent page (`/chat/$agentId`) splits into resizable **Configure** + live **Chat** panes on desktop (shadcn `Resizable`) and `Chat` / `Configure` `Tabs` on mobile (`useIsMobile`). Configure reuses `AgentSettingsForm` (compact mode: name, instructions, context blocks, model + effective effort, tools, voice, MCP) and links to **All settings** (`/settings/$agentId`). Creating an agent navigates to `/chat/$agentId?setup=1` with a template `setup` checklist (`add-mcp-server`, `enable-voice`, `fill-block:<label>`) exposed through `agentSettings`; it collapses (shadcn `Collapsible`) and focuses the chat input when every step is satisfied. No new API or data layer | Desktop shows resizable Configure + Chat; mobile shows tabs; a new agent lands on Configure with its setup checklist which collapses when complete and focuses chat; All settings remains reachable | W3 |
| **S0** 📜 Client contract | §6b: hare-web `/api/v1` JSON routes (orgs, agents, connect token, catalog, definition versions) behind a Better Auth bearer; `oauthProvider` with the public PKCE client `hare-apple` (moved up from M2); the definition JSON Schema (`agentDefinitionJsonSchema`, input and output) and `hareSettingsResponse` served as JSON Schema; `docs/revamp/05-client-protocol.md` documenting the agent WebSocket frames pinned to `agents` 0.37.1, with recorded frame fixtures | Schema snapshots fail on any change; `/api/v1` refuses a missing, expired or non-member bearer; the bearer connect token equals the server function's; PKCE sign-in against local hare-web; fixtures are recorded from a real `HareChat` turn | F4, A4, W3 |
| **S1** 📱 App shell | `apps/apple` (§6b): one multiplatform target for iPhone, iPad and Mac plus the `HareKit` package; sign-in screen, then `NavigationSplitView` with orgs and agents in the sidebar and chat in the detail. Stock SwiftUI, no custom styling. The scaffold uses a stub client; the real one follows S0 | `HareKit` decodes the S0 fixtures; `xcodebuild` builds for the iOS Simulator and macOS; a macOS CI job runs both | S0 (scaffold first) |
| **S2** 💬 Native chat | Agent WebSocket client (`URLSessionWebSocketTask`) with a fresh connect token per connect; a chunk reducer that turns `cf_agent_use_chat_response` bodies into `UIMessage`s, as the AI SDK's `processUIMessageStream` does; native rows per part (text as Markdown, reasoning and tools in `DisclosureGroup`, hare `data-*` notices) and an unknown-part row with its raw JSON. Send while busy with queued messages and cancel (`cancelQueued`), stop (`cf_agent_chat_request_cancel`), retry (`trigger: 'regenerate-message'`), stream resume, history pager, draft kept per agent (L6, L8) | The reducer replays recorded streams to the same `UIMessage` JSON the TS reducer produces; unknown part renders; queue and cancel; reconnect fetches a new token and resumes | S1, W2 |
| **S3** 🎙️ Native voice | `agents/voice` protocol v1 (§6b) on its own socket to the same DO: `AVAudioEngine` capture resampled to PCM16 mono 16 kHz, `pcm16` playback through `AVAudioPlayerNode`, `AVAudioSession` voice-chat mode for echo cancellation, barge-in through `interrupt`, live transcript. Shown only when `voiceEnabled` | Protocol fixtures; resampler test (48 kHz → 16 kHz); `playback_interrupt` stops playback; a disabled agent gets no call button | S2, A8 |
| **S4** 🔔 Push | `push_devices` table (user, org, APNs token, environment); `/api/v1/devices` register and remove; `HareChat` sends an APNs alert when a reminder fires or a reply finishes with no client connected, via a token-signed request with the `.p8` key as a secret **[verify: Workers `fetch` reaches APNs over HTTP/2; else a relay]**; the app registers, asks permission, and a tap opens the agent's chat. Andrew creates the APNs key and bundle id; agents never touch App Store Connect | Devices are scoped to their user; a reminder with no connection sends one push (APNs mocked at the `fetch` boundary); a 410 deletes the device; a connected client gets no push | S1, A6 |
| **S5** ⚙️ Native settings | A `Form` generated from the definition JSON Schema (input) and filled from `getSettings`: sections, toggles, steppers within schema bounds, and pickers fed by `/api/v1/catalog` with prices (L5); effective effort or "provider default" (L1). Shows only what web settings show (nothing ahead of its enforcing code). Save posts a new version through `/api/v1`, with the same server validation as W3 | Every section renders from the schema; an unknown field kind falls back to a read-only row; save round-trips; a member sees the form read-only | S0, S2, W3 |
| **X1** 📦 Export and import agents | An agent's active `AgentDefinitionV1` downloads as a JSON file `{ "$schema", "kind": "hare.agent", "version": 1, "name", "description", "definition" }` (owners and admins; also `GET /api/v1/orgs/{org}/agents/{agent}/export`). Import (web dialog and `POST /api/v1/orgs/{org}/agents/import`) parses the file with the definition schema, migrates older `version`s forward, and creates a new agent through the same validation as a settings save (`saveAgentVersion`: catalog models, effort, speaker, STT, MCP hosts). A model the importing org's catalog doesn't offer is swapped for the default with a visible notice (never silently). Before creating, the dialog shows what the agent can do: enabled tools, MCP hosts, voice, reminders. Never carried: thread, memory contents, workspace files, MCP OAuth tokens, spend caps; the importer connects their own MCP accounts. Templates export in the same format | Round trip: export then import yields an equal definition; a file with unknown keys, a bad `version` or a private/own-host MCP URL is refused server-side; an unoffered model is swapped with a notice; a member cannot import; nothing user-private appears in an export; the JSON Schema for the file is published next to the definition schema | W3, S0 |
| **J1** 🧩 Settings from one json-render spec | hare-web builds the settings screen as a json-render spec (`{ root, elements, state }`, `@json-render/core`) from the definition JSON Schema, the live catalog and the effective values (L1, L5), served by `getSettings` and `/api/v1`. Web renders it with `@json-render/shadcn`; the SwiftUI app with json-render's Swift package (`JSONRenderCore` + `JSONRenderSwiftUI`, SPM from `vercel-labs/json-render` ≥ 0.23.1); Android later with `@json-render/react-native`. Save stays the existing validated version write. One hare catalog of allowed components (field, select with prices, toggle, stepper, list editor, notice) shared by every renderer. Replaces the hand-built W3 form and S5's schema walker | The same spec renders on web and iOS with the same sections and values; an unknown component falls back to a read-only row; save round-trips; a member gets a read-only spec; spec snapshots fail on unreviewed changes | W3, S5 |
| **J2** 🪄 Generative UI in chat | Agents can return a json-render spec as a `data-hare-ui` message part (a tool the definition can enable), limited to hare's catalog (tables, cards, charts, forms, approval buttons). Web renders it with `@json-render/shadcn`, SwiftUI with the Swift package, Slack/Teams later with `@json-render/chat`. Actions round-trip to the agent as a message or a callable; specs are validated against the catalog server-side and never run code | A spec outside the catalog is rejected and shown as JSON; the same part renders on web and iOS; an action reaches the agent once; streaming partial specs render progressively | J1, A6 |
| **A10** 📡 MCP Events + inbound webhooks | Hare as an MCP Events client ([SEP-3415](https://modelcontextprotocol.io/seps/3415-events-extension), spec revision 2026-07-28; Beta, pin the version): for each connected MCP server that advertises the events extension, the agent can subscribe in **webhook** mode (`events/subscribe` with a per-agent callback URL on hare-agents, TTL refreshed by an alarm; poll mode as fallback; never `events/stream`, which would keep the DO awake). Incoming events are verified (Standard Webhooks HMAC-SHA256 signature, timestamp window, replay ids), deduped, and start an agent turn in the agent's thread (L-events: same gates and ledger as user turns, `meter` per turn). The same endpoint also accepts **generic signed webhooks** from any service (per-agent URL + rotating secret, Standard Webhooks format), so non-MCP senders work too. Settings: per MCP server, which event types wake the agent; per agent, webhook secret show/rotate. No server-specific code (Pigeon is just one compliant server) | A signed event starts exactly one turn; a bad signature, stale timestamp or replayed id is refused; TTL refresh keeps the subscription alive and a removed server unsubscribes; an event while a turn runs is queued; event turns are gated and charged; poll fallback works against a server without webhooks; generic webhook round trip | A7, A5 |
| **A11** 🧰 Modern MCP client features | Keep hare's MCP client current with the spec: elicitation (`elicitation/create` shown as a form in chat, web + native), MCP Tasks for long-running tool calls (park the turn, resume on completion), resource subscriptions (`resources/subscribe` updates as events), structured tool output, and MCP Apps tool UI rendered through json-render where possible (J2). Track the `agents` SDK first and only add what it doesn't ship | Per feature, against a test MCP server: elicitation round trip; a task completes after the turn parks; a resource update reaches the agent; unknown features degrade to plain text | A7, J2 |
| **K1** 🧱 One operations layer + Elysia API | Rule: everything the UI can do is an operation in a package, and every surface is a thin client of one API. Move the logic now in hare-web's `*.server.ts` files (agents, settings, versions, members/invites, usage, admin, catalog, connect tokens) into `@hare/core` operations: each one a zod input, a permission (org role or platform admin), and a function of `(ctx, input)` over `@hare/data`. One Elysia app (`elysia`, `@elysiajs/openapi`) exposes every operation under `/api/v1`, mounted in hare-web on Workers (Better Auth stays at `/api/auth`; session cookie or bearer/OAuth token). Web calls it through Eden treaty (`@elysiajs/eden`) inside TanStack Query; TanStack Start server functions and the hand-written `/api/v1` routes go away. The OpenAPI document replaces `api-v1.schema.json` as the native contract (Swift client generated with swift-openapi-generator; Android later). Spike first: Elysia on Workers in TanStack Start (adapter, AOT off) | No business logic left in `apps/`; every web screen works through Eden; each operation has one test at the operation layer plus a contract test that the OpenAPI document lists it; a permission test per operation; Swift contract tests pass against the generated OpenAPI | W4, S5 |
| **K2** 🔌 MCP, CLI and SDK over the API | Thin surfaces over K1, no logic of their own. **MCP** (`createMcpHandler` on hare-web at `/mcp`, OAuth through Better Auth's oauthProvider): tools generated from the operation registry, so all of hare's management (agents, settings, versions, members, usage, credits for admins) is an MCP tool, plus each agent exposed as an MCP server (chat with it as a tool, its events via A10). **CLI** (`hare`, npm `hareai` reclaimed per the hare-direction note): Eden treaty + device/OAuth login. **TS SDK** (`hareai`): the Eden client and types re-exported. Surfaces are generated from or typed by the registry, so a new operation shows up everywhere | Every operation is reachable from MCP, CLI and SDK (a test walks the registry); MCP OAuth round trip; an MCP client can create an agent, change a setting and chat with it; CLI login + agent list against production | K1, A10 |
| **W6** 🗂️ TanStack DB as the web data layer | Use **TanStack DB** (collections and live queries over K1's API: agents, versions, settings, usage) as the web app's data layer, with TanStack Start route loaders calling `queryClient.ensureQueryData` (data before paint, no spinner flashes), `@tanstack/react-router-ssr-query` for SSR hydration (upgrade TanStack Query as it requires; also fixes the settings title hydration mismatch), `placeholderData: keepPreviousData`, and pending components with a minimum delay so pages never show spinners. Better network resilience is a natural side effect; the reconnect banner that keeps chat visible when the socket drops is already shipped (#402) | Live queries update views when collections refetch or mutate; SSR hydration produces no mismatch on settings; no route shows a blank spinner longer than its minimum delay; the reconnect banner keeps chat visible and does not duplicate or drop messages | K1 |
| **A12** 🧭 Full Agents SDK + Think parity, config-driven | Audit every agent-level option `agents` and `@cloudflare/think` expose at the pinned versions (and each upgrade): Think config (session, compaction, context blocks, loop, tools), sub-agents, agent tools, detached runs, tool approval, attachments, schedules, workflows, MCP client options, voice options, codemode/sandbox where available. Each becomes a definition field (L1/L2), shown in settings (L5) with the effective value, unless it's platform-level (§ out of scope). Fold in Tern's lessons (queued sends, per-provider reasoning effort, model fallback, truthful settings, compaction tuning). Output: `docs/revamp/06-sdk-parity.md` table (SDK option → definition field → UI → status), kept current by a test that fails when a new SDK option isn't classified | Parity table complete; the test fails on an unclassified option; every "exposed" row has a definition field, a settings control and a runtime test | — |
| **A13** 🧑‍🤝‍🧑 Sub-agents and background tasks | Definitions can declare sub-agents (another hare agent or an inline definition) exposed to the model through the SDK's `agentTool`; runs can be **detached** (non-blocking): the turn ends, progress streams as `data-agent-progress`, completion posts back into the thread via `onFinish`, with the SDK's budget and no-progress limits as settings. Each sub-agent run is metered and gated like a turn. Web + native render progress and completion | A detached run completes after the parent turn and posts its result once; progress renders live; a stuck run is given up at its budget; sub-agent spend lands in the ledger with the parent's agent id | A12, A5 |
| **A14** ✋ Tool approval | Per tool and per MCP server: `always`, `ask`, `never`. `ask` uses the AI SDK's tool approval (`needsApproval`) so the turn pauses with an approval card (web, native, later push); approve/deny resumes the turn. Default `ask` for MCP tools marked destructive by their annotations | Approve and deny both resume correctly; a denied tool never runs; a pending approval survives reconnect; annotations set the default | A12 |
| **A15** 📎 Attachments | Images and files in chat (web + native): upload to R2 per org, pass as AI SDK file parts to models that accept them (catalog flag), text extraction for documents otherwise; size and type limits as settings; storage metered | An image reaches a vision model; a PDF's text reaches a text model; oversize/unsupported files are refused with a clear message; files are org-scoped and deleted with the agent | A12 |
| **A16** ⏰ Scheduled tasks | Recurring prompts on cron ("daily brief at 8:00"), per agent, using the SDK's `schedule` with the agent's timezone; listed and editable in settings; each run is a gated, metered turn in the thread (and later a push) | A cron task fires on time in the agent's timezone; editing/removing reschedules; a refused run (no credits) is logged, not retried forever | A12 |
| **H1** 🏠 Easy self-host | Optional features stay optional: email/password sign-in when no GitHub app is configured, no credit gate in self mode, `AI_GATEWAY_ID` optional, first user on empty `user` table becomes admin, and safe defaults for unset vars; `docs/self-hosting.md` documents fork and deploy (fork, create a D1 database, put its id in `wrangler.jsonc`, apply migrations, set the few required secrets, deploy both Workers via Workers Builds on the fork or `wrangler deploy`). Deploy button skipped: it supports one Worker per button, so forking is the path. | Sign-in works via email/password when GitHub vars are unset and via GitHub when set; first user on empty `user` table gets admin role; chat works with no `AI_GATEWAY_ID` or credit gate in self mode; missing optional vars use safe defaults and never throw | F3, A4 |
| **R1** 💥 Reset `hare-db` (**destructive; stops for Andrew's explicit go-ahead in-session right before step 3; no agent runs it unattended**) | The PR adds `scripts/reset-hare-db.sh` and its runbook section; running it is a separate, attended step. 1. Record a D1 Time Travel bookmark (`wrangler d1 time-travel info hare-db`) and export the database (`wrangler d1 export hare-db --remote`) to `~/.cache/hare-revamp/hare-db-<date>.sql`, outside the repo. 2. Take the old `hare` Worker down at the same moment (remove its routes and custom domain, disable its deploy pipeline), since it cannot run on the new schema. 3. Drop every old table, `d1_migrations` included, from a list read from `sqlite_master` (skipping `_cf_KV` and `sqlite_*`). 4. Dispatch `db-migrate.yml` to apply the new `0000` through the manual migration gate (§2). The script refuses to run without the bookmark and export files, a typed confirmation of the database name, and the break-glass variable | On a local D1 with the old migrations `0000`–`0008` applied and seeded: the script drops all 25 old tables, keeps `_cf_KV`, and the new `0000` then applies cleanly; it refuses without the confirmation, without the export file, or outside the break-glass variable; `check-pending-migrations.sh` fails before step 4 and passes after | F2 |
| **P1** 🚀 Deploy | Workers Builds for both Workers (§9); custom domains; secrets; `hare-prod` gateway + Policy; Unified Billing credits. No BYOK key under alias `default` unless intended, because it takes precedence over credits (L9). Runbook `docs/revamp/runbook.md`. First deploy of the skeletons | Build passes; deploy gate fails with a pending migration, passes after dispatch | F2, R1 |
| **A5** 💰 Ledger + caps | §6: integer micro-USD money helpers; append-only `ledger_entries` (triggers) with a derived, checked balance; turn gate and step gate; per-step charge with `ref` idempotency in one `db.batch`; compaction charge; notices; DO turn table; records the answering model and the fallback flag (L4); hourly reconcile cron (balance invariant + AI Gateway cost by `org`) into `reconcile_runs`; `grant`/`adjust`/`setCaps`/`suspend` in `@hare/data` | See "A5 test list" below. All of it runs in workerd against real D1 (miniflare), never a mocked database | A4, A3 |
| **W4** 💳 Usage + admin | Org usage page (balance, TanStack Table ledger with model, fallback and cost source, today per agent, org cap); admin page (orgs, grant, caps, markup, suspend, voice toggle, and the platform's Unified Billing balance). Every amount is labeled with its unit; Unified Billing API amounts are cents. Each charge shows which credential paid (`credential`: credits now, `byok` from A9) (L9). Reconcile runs and drift are listed. shadcn components at defaults (L7) | Admin-only functions; grant writes entry + balance; suspend blocks `connectToken`; cents↔micro-USD conversion is tested both ways | W1, A5 |
| **A9** 🔑 Gateway models + BYOK | Turn on AI Gateway catalog models (`anthropic/*`, `openai/*`, `google/*`, …) on credits, and per-org BYOK, as designed in §6a: catalog refresh of gateway models; gateway-reported cost with pending→settled charges (L3); reasoning effort through `createAI` for each prefix (L2); `org_provider_keys` (envelope-encrypted) with add, test, rotate and delete; BYOK turns as model objects with `vendorKey: "request"`; `byok_fee` meter; gateway TTS voices; settings and usage UI for keys and the paying credential | An unpriced gateway turn settles to the gateway cost and is never 0 or "unknown"; pending charges count toward caps; the outgoing request carries `reasoning` for `google/*`, `anthropic/*`, `openai/*`; a BYOK turn sends the org's key, is charged only `byok_fee`, and records `credential = byok`; a fallback leg without a key is charged as credits; a revoked or invalid key fails the turn with a notice and never falls through to Unified Billing; key plaintext never appears in logs, errors, D1 or the definition; one org cannot use another org's key; deleting the org deletes its keys | A5, W3, W4 |
| **B1** 💳 Stripe | Prepaid credit purchases through Stripe Checkout; the webhook grants ledger credits idempotently by event id; card-on-file gate for a free tier. Planned in detail when A5 merges | Planned with the unit | A5, W4 |
| **D4** 🔥 Retire old hare | After M1 acceptance and Andrew's sign-off, delete `apps/web` and every old package (§1); move pins into the catalog; drop old vitest aliases and e2e job; rewrite `CLAUDE.md`/`README.md` | `bun check` green on new code only | M1 accepted |
| **D5** (Andrew, no PR) | Delete the old Vectorize `hare-memory`, KV, R2 `hare-storage` and the old `hare` Worker script; archive Stripe products. `hare-db` stays: it is the new app's database since R1 | — | D4 |

**Order from here** (as of 2026-12-21: everything through W5, S0, S1, A5, R1 and P1 is merged and deployed; S2 is in review):

- make the live app fully usable: mobile layout and scroll fixes, then the E2E suite for every flow (not required for merge);
- W7 → H1 (easy self-host: optional features stay optional, `docs/self-hosting.md` fork-and-deploy guide);
- S2 → S3, S4 and S5 in parallel;
- K1 next, together with W6 (TanStack DB as the web data layer with route loaders, moving the web client to Eden in the same pass), then K2;
- A12 parity audit, then A13 sub-agents/background tasks, A14 tool approval, A15 attachments, A16 scheduled tasks;
- X1 once the app is fully usable;
- A10 (MCP Events and inbound webhooks: what lets a Tern-style agent run on hare with Pigeon over the spec), then A11;
- J1 (one settings spec for every platform), then J2 (generative UI in chat);
- then W4 → A9 → B1;
- template units (T) as their capabilities land (§7a);
- the gallery (X2, §7b) as its own milestone.

### 7a. Template units after M1

Later template units wait on a capability unit, each planned when its milestone starts. Details are in
`04-templates.md` §4.

| Unit | Templates | Waits on |
|---|---|---|
| T3 | `coder`, `project-manager`, `worker-builder` | C-code (extension tier, `LOADER`, skills) |
| T4 | `browser-agent` | C-browser |
| T5 | `research-team` | C-subagents |
| T6 | `intake-forms`, `approval-report` | C-workflows, C-approvals |
| T7 | `email-agent` | C-email |
| T8 | `slack-bot`, `telegram-bot` | C-channels, credential vault |
| T9 | `github-webhooks` | C-task (`HareTask`, webhooks) |
| T10 | `knowledge-base` | C-ai-search |
| T11 | `mcp-server`, `openapi-mcp`, `mcp-app` | C-mcp-server (M3); `openapi-mcp` also C-code |
| T12 | `phone-agent` | C-telephony |
| T13 | `media-studio` | A9, R2 files |
| T14 | `coding-sandbox`, `github-issue-bot` | C-containers |
| T15 | `paid-tools` | C-payments (not planned until there is demand) |

### 7b. Gallery (X2, later milestone)

A public gallery of shared agents, built on X1's file format. Planned in detail when it starts; the shape so far:

- A `shared_agents` table: author (user and org), name, description, the exported definition, version, created and
  updated times, fork count, and a review status. The 7 built-in templates are its first entries.
- Publishing is opt-in per agent and strips the same private data as an export. Entries carry an author and need a
  review step before they're listed, because shared instructions can direct an agent to misuse the importer's tools.
- "Use this agent" runs X1's import, including the capability summary and model swap notice.
- Later: search and tags, author pages, and paid listings once billing (B1) exists.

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
| Deploy (main) | `scripts/check-pending-migrations.sh && bun run --cwd apps/web deploy` | `scripts/check-pending-migrations.sh && bunx wrangler deploy -c apps/agents/wrangler.jsonc` |
| Non-main branches | `wrangler versions upload` (preview URLs) | No builds (DO Workers have no preview URLs) |
| Watch paths | `apps/web/**`, `packages/{definition,data,kit}/**`, `bun.lock` | `apps/agents/**`, `packages/{definition,data,kit}/**`, `bun.lock` |
| Domain | `hare.biermancollective.com` | `hare-agents.biermancollective.com` |

Andrew's dashboard steps, which are not code:

- Approve and watch the `hare-db` reset (R1); no new database is created.
- Deploy hare-agents before hare-web (hare-web's `HARE_AGENTS` service binding needs it to exist).
- Connect both Workers Builds projects, with build variables `BUN_VERSION=1.5.x` **[verify the image honors it]**.
- Set secrets: `BETTER_AUTH_SECRET`, `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET` (a new GitHub OAuth app for the new
  hostname), and `AI_GATEWAY_ID=hare-prod`.
- Create the `hare-prod` gateway: metadata logging on, payload logging off, caching off, and the Policy budgets.

hare-agents keeps the default DO code-update behavior. Gradual deploys come after M1.

## 10. Risks

1. **Think is experimental and its storage is forward-only.** Pin exact versions. A Think bump is its own PR,
   tested with the stub-model suite before deploy. Rollback means fix-forward.
2. **Unverified SDK paths:** a string `getModel` with `getGateway` metadata, reasoning effort for string ids (a
   tested A4 requirement, L2), the step-level stop condition (A5), how the gateway reports per-request cost (A9, L3),
   and jwt-plugin custom claims. A4, A5, A9 and F4 prove each one first, and the fallbacks are named in §4–§6a.
3. **Unmetered spend:** compaction, web search, voice, and reminder loops. Each has a meter or limit in A5/A6/A8.
   The gateway Policy is the hard backstop. Overdraft is at most one step per in-flight turn (§6).
4. **Lockfile and catalog churn** while two dependency worlds coexist. Mitigations: direct pins plus the exception
   list, PRs merged one at a time, and rebase before merge.
5. **MCP OAuth and SSRF.** The callback route is the only unauthenticated path. User-supplied MCP URLs are
   https-only, with IP literals, `*.biermancollective.com` and Cloudflare API hosts rejected.
6. **The `hare-db` reset is destructive.** It is safe only because production holds nothing to keep (§12.1: no
   credits, no Stripe customers, no returning users). R1 takes a Time Travel bookmark and an export first, and an
   agent never runs it without Andrew's go-ahead in the session.
7. **A Workers Builds monorepo with bun 1.5** may need build image settings. P1 proves it on the skeletons before
   any feature lands.

## 11. Out of scope for M1

- CarPlay, widgets, Android, and web push. The SwiftUI app and APNs are in (S0–S5).
- The BYO-agent tier (`hare-connect`). The public agent gallery is X2 (§7b), a later milestone; export and import (X1) are in.
- Extensions (Dynamic Workers), code execution, browser, skills, and sub-agents.
- The free tier. Stripe purchases are B1, after A5.
- The no-code builder, and templates whose capabilities are not in M1 (`04-templates.md` lists them).
- The task host, messenger channels, and the credential vault. (MCP Events and inbound webhooks are A10.)
- MCP server exposure (`createMcpHandler`) and the OAuth provider for third-party clients.
- Multi-thread conversations, version rollback UI, gradual deploys, and the upgrade sweeper.
- Per-tenant analytics (Tail Worker/AE) and email. (Gateway reconciliation is now in A5.)

## 12. Decisions (Andrew, 2026-12-21)

The questions this section used to hold, with Andrew's answers and what changed.

### 1. Database: keep `hare-db`, reset it cleanly (R1)

Andrew asked "why not just migrate it?", then decided: "i would keep same db, i don't want like db 2, or do it
cleanly idc."

**Why not migrate the data.** A read-only check of production `hare-db` (2026-12-21) found:

| What | Count |
|---|---|
| Users | 6, all email + password (`credential` provider), none email-verified, no GitHub sign-ins |
| Who they are | 3 are Andrew's own (his account and two `+alias` test accounts); 3 are outside sign-ups (one in Jun 2026, two in Nov 2026) whose only session is the sign-up itself |
| Workspaces / members | 7 / 4 |
| Agents / versions / deployments | 4 / 1 / 1 |
| Conversations / messages | 0 / 0 |
| Usage rows | 6 |
| Credits / Stripe | no `creditsBalance` column (that migration never applied); 0 Stripe customers; every workspace on plan `free` |
| Migrations | 9 of the repo's migrations applied (`0000`–`0008`, last on 2026-04-06); 27 tables |

What each path would cost:

| Path | Cost | What it buys |
|---|---|---|
| In-place schema migration | A chain of `DROP`/rewrite migrations on production across 25 tables, past the M1 additive-only rule, plus tests that rebuild the old schema; the old `user`/`account`/`session`/`verification` tables have the same names as Better Auth 1.6's but a different shape | Nothing: no row in them is worth keeping |
| Import users and accounts | An import script with tests | Nothing: all 6 users signed up with email + password and new hare is GitHub-only, so an imported `account` row cannot sign anyone in. A GitHub sign-in with the same email would create a fresh user anyway |
| **Reset in place (decided)** | R1: bookmark, export, old Worker down, drop all old tables, apply new `0000`. One attended run | Same database name and binding, a clean schema, nothing to keep compatible. Andrew signs in with GitHub and gets a new personal org; the old agents' settings do not map to the new definition and are not carried over |

R1 is destructive on production and stops for Andrew's explicit go-ahead in-session right before the drop. The
export stays in `~/.cache/hare-revamp/`, and D1 Time Travel can restore the bookmark for 30 days on the paid plan.

### 2. Ledger: D1, charge-after-step, tested like money

Yes, with the bar in §6: integer micro-USD, append-only entries, a `ref` idempotency key per step, a derived and
checked balance, a step gate that bounds overdraft to one step per in-flight turn, hourly reconciliation against AI
Gateway, and A5's explicit test list including fast-check properties.

### 3. Models: Workers AI only at launch; BYOK after A5

- Launch offers only priced Workers AI models from the live catalog (A3). Default model: the cheapest priced
  tool-calling Workers AI model, fallback Gemma (unchanged).
- Gateway catalog models and per-org BYOK arrive together in A9, after A5 (§6a). BYOK usage is not billed (§6a).
- **Still open:** the markup value (`markup_bps`; 1.25× is the placeholder).

### 4. Who chats with an org's agents

Every member chats with the org's agents, each in their own thread, and the org pays. Invite links (W5) are low
priority: W5 stays in M1 but is scheduled last.

### 5. Voice

In M1: A8 stays, behind the admin org flag, metered as `voice_sec`, on Workers AI STT and TTS until A9 adds gateway
voices.

### 6. Templates (new requirement)

"Pretty much everything buildable on CF agents via their templates we need to have ready to go." `04-templates.md`
inventories Cloudflare's agent templates and examples, designs the template system, marks the M1 set, and adds the
T units to §7.
