# Hare revamp 01: audit of the existing code

Base: `revamp/lean-core` at `9d18b47` (= `origin/main`). Judged against the vision in the shared
revamp brief (Agents SDK host classes, Think by default, a thin app layer, native apps, GitHub
auth, metered credits). Line counts are rough `wc -l` over `.ts/.tsx/.rs/.css`, tests included,
generated route trees excluded. I ran no builds or tests and made no calls to Cloudflare.

## TL;DR

- The repo has about 110k lines in 2 apps and 17 packages. The core that matters is roughly
  `packages/agent/src/hare-agent.ts` (887 lines), the chat routes and Better Auth. That core is
  weak. Most of the volume is the UI (`packages/app`, 25.5k), the LLM tool zoo (`packages/tools`,
  24.4k incl. 11.4k of tests), and API routes for features with no UI.
- Keep: Better Auth wiring, tenancy tables, the agent and agent-version rows, the templates and
  snippets content, the embed widget idea, hashed API keys, the SSRF helpers, `@hare/ui`, and
  the shape of the credit packs.
- Rewrite: the agent runtime (to Think and the other SDK host classes), the API layer, billing (to
  a per-tenant ledger), and the web app (to TanStack Start pages over a much smaller API).
- Delete: Tauri, the `hareai` SDK, the CLI, docs generation, the `@hare/security` package (it has
  no importers), and most of the tool zoo. Also delete workflows, guardrails, knowledge base,
  analytics, webhooks and fake deployments.
- **Three things to do before any deletion lands on `main`:**
  1. `.github/workflows/db-migrate.yml` applies D1 migrations to production on every push to
     `main` that touches migrations, and it sets `continue-on-error: true`.
  2. The `sql_query` tool can read the Better Auth `account` table (password hashes and OAuth
     tokens) because its denylist uses the wrong table names.
  3. The public embed chat is unauthenticated, with no credit check and no rate limit.

## 1. Inventory

Lines include tests. "Non-test importers" counts files outside the package that import it,
excluding tests.

| Path | Name | Lines (tests) | Internal deps | What it is |
|---|---|---|---|---|
| `apps/web` | `web-app` | 15.4k (11.8k e2e in `apps/web/e2e`, 3.6k MDX in `apps/web/content`) | agent, api, app, auth, config, db, security, tools, types, ui | The single Worker. `src/server.ts` routes `/api/*` to Elysia and everything else to TanStack Start SSR, and re-exports the DOs `HareAgent` and `HareMcpAgent`. Routes in `src/routes/**` are thin shells over `@hare/app` pages. Holds the D1 migrations (`apps/web/migrations`), `public/widget.js` (285-line embed script), Playwright e2e, and docs MDX. |
| `apps/tauri` | `hare-tauri` | 0.55k | app, auth, config, ui | A Tauri desktop shell that hydrates the same TanStack app (`src/client.tsx`; `src-tauri/src/main.rs` is 9 lines). A webview wrapper. |
| `packages/agent` | `@hare/agent` | 6.0k (3.4k) | checks, config, db, tools, types | Runtime. `hare-agent.ts`: an `Agent` (agents@0.3.3) with a hand-rolled loop over `streamText` + `stepCountIs(5)`. Messages live in `this.state` (broadcast to every client), the context is capped at 50 (`:49`), and `runMaintenance` truncates storage to 100 messages (`:51`, `:808-812`). WebSocket and HTTP each have their own copy of the inference code (`todos/012`). Also `mcp-agent.ts` (an McpAgent that exposes all system tools), `edge-agent.ts`/`factory.ts` (a stateless "universal" agent used by the chat and embed routes), `providers/workers-ai.ts` (the only provider, with optional AI Gateway), `memory.ts` (D1 conversation store), `router.ts`, and `tool-adapter.ts`. |
| `packages/api` | `@hare/api` | 12.9k (0.7k) | agent, auth, checks, config, db, email, security(dev), tools, types | Elysia app (`src/elysia/app.ts`) that mounts 29 route modules: agents, tools, workspaces, members, api-keys, schedules, chat, agent-ws, embed-public, mcp, memory (Vectorize), billing + Stripe webhook, usage, analytics, business-analytics, webhooks, audit-logs, activity, feedback, guardrails, knowledge-base, workflows, logs, health, dev seed, user-settings, auth. Services: `credits.ts`, `billing-usage.ts`, `deployment.ts`, `vector-memory.ts`, `webhooks.ts`, `custom-tool-executor.ts`. |
| `packages/app` | `@hare/app` | 25.5k (1.6k) | agent, api, auth, config, types, ui | React UI in feature-sliced layout: pages 9.2k, widgets 7.3k (29 widgets: agent-builder, chat-interface, onboarding-wizard, onboarding-tour, guardrails-config, knowledge-base, memory-viewer, version-history, …), shared/api 5.9k (Eden client + hooks), features 1.2k. |
| `packages/tools` | `@hare/tools` | 24.4k (11.4k) | checks, config, types | 59 "system tools" and a registry. Includes `sql.ts` (D1), `kv.ts`, `r2.ts`, `sandbox.ts` (`new AsyncFunction` with regex blocking, `:415-470`), `http.ts`, `browser.ts`, `search.ts`, `ai.ts`, `data.ts`/`transform.ts`/`validation.ts`/`utility/*` (lodash-like tools exposed to the LLM), `integrations.ts`, `agent-builder.ts` (validate, export and suggest-tools for agent configs), `agent-control/*` (an agent managing agents), `delegate.ts`, and `security/ssrf.ts`. |
| `packages/db` | `@hare/db` | 4.2k (1.9k) | config, types | Drizzle schema: 37 tables in `src/schema/*.ts`, plus `zod.ts` (drizzle-zod) and `relations.ts`. |
| `packages/auth` | `@hare/auth` | 1.2k (1.0k) | db, email | Better Auth server (`src/server.ts`) and client (`src/client.ts`). |
| `packages/config` | `@hare/config` | 4.2k (0.3k) | — | Mixed bag: `config.ts` (a 1.3k-line object with enums, defaults and error strings), `models.ts` (lists Anthropic/OpenAI models that have no provider wired), `templates.ts`, `snippets.ts`, `content.ts`, `navigation.ts`, `logger.ts`. |
| `packages/types` | `@hare/types` | 1.6k (0.3k) | — | Zod and TS types, including `CloudflareEnv` (`src/cloudflare.ts`). |
| `packages/checks` | `@hare/checks` | 0.14k | — | `isString`, `getErrorMessage`, and similar helpers. 40 importers. |
| `packages/ui` | `@hare/ui` | 2.2k | — | shadcn components and Tailwind styles. 74 importers. |
| `packages/email` | `@hare/email` | 0.6k (0.1k) | checks | Resend and react-email templates (password reset, invitations). |
| `packages/security` | `@hare/security` | 3.5k (2.4k) | config, types | CSRF, encryption, password and audit helpers. **0 non-test importers.** Dead. |
| `packages/testing` | `@hare/testing` | 2.0k | config, db, types | Factories, seeds and mocks. Used only by tests. |
| `packages/sdk` | `hareai` | 0.5k (0.2k) | agent, tools, types | Re-export facade. **Published on npm as `hareai@0.1.0` (2026-04-06).** |
| `packages/cli` | `@hare/cli` | 0.5k | — | `create-hare-agent` scaffolder with string templates. Not published. 0 importers. |
| `packages/docs` | `@hare/docs` | 1.0k (0.3k) | — | TS-AST doc generator for the SDK. 0 importers. |
| `packages/typescript-config` | | config only | — | Shared tsconfig. |
| `scripts` | `@hare/scripts` | 3.4k | — | checks runner, catalog/dep checks, worktree setup, Tauri route sync, custom lint. |

Other repo cruft:
- `todos/` (24 review items, several stale because they reference Hono paths)
- `tasks/prd*.json`, `.ralph-tui/`, `docs/plans/*` (7 April plans)
- `CLAUDE.md` and `README.md` still describe a Hono API. The code is Elysia (`packages/api/src/elysia`).
- Leftover Hono deps in `apps/web/package.json:35,46,60,82`, `packages/app/package.json:79,85`
  and `packages/security/package.json:15`.

## 2. Verdicts

Each verdict is judged against the brief's vision: SDK host classes do the agent work, and hare
is a thin, multi-tenant app layer with native clients.

| Unit | Verdict | Reason |
|---|---|---|
| `apps/web` (Worker + TanStack Start shell) | **Rewrite (keep the shell)** | The single-Worker layout and TanStack Start are right. The routes become a small set over a new API, the e2e suite (11.8k) gets deleted with the features it tests, and the SDK docs MDX goes. |
| `apps/tauri` | **Delete** | The plan calls for native SwiftUI, and this is a webview wrapper. It also added a `sync-tauri` step to the old `scripts/checks.ts` (since replaced by native Bun/Turbo checks). |
| `packages/agent` | **Rewrite** | It reimplements what Think already provides: the loop, history (truncation at 100 messages in `state`), tool adapter, schedules, and three duplicate inference paths. It is also Workers-AI-only. Replace with `HareChatAgent extends withVoice(Think)` (Tern's core, per tenant), `HareTaskAgent extends Agent`, and `HareMcpAgent extends McpAgent`. Nothing in `hare-agent.ts`, `edge-agent.ts`, `factory.ts`, `router.ts`, `tool-adapter.ts` or `memory.ts` survives as code. |
| `packages/agent/src/mcp-agent.ts` | **Rewrite (keep the idea)** | Exposing a workspace as an MCP server is a good idea, but the current one exposes the whole tool zoo, including platform-D1 SQL, and defaults `workspaceId` to `'default'` (`:190`). |
| `packages/api` | **Rewrite (much smaller)** | The surface should be about 6 route groups: auth, tenants/members, agents + versions, the agent connect/directory for native apps, credits/ledger, and api-keys. Elysia vs Hono vs TanStack server functions is a separate decision. Elysia on Workers needed several runtime fixes (recent commits `c16a67c2` and earlier), so I lean towards Hono or Start server functions. |
| `api/routes/{workflows,business-analytics,guardrails,knowledge-base,feedback,activity,logs,webhooks,audit-logs,dev}` | **Delete** | These are not in the lean core. Workflows has 5 tables and an API with no UI route. Cloudflare Workflows, Think and Agent schedules cover what's left. |
| `api/routes/chat.ts`, `embed-public.ts` | **Delete** | They are stateless copies of the chat loop over D1 `conversations`/`messages`, and they bypass the DO. Chat moves into the host class. |
| `api/services/deployment.ts` + `deployments` table | **Delete** | "Deploy" only flips status rows. Nothing is deployed. |
| Billing (`routes/billing.ts`, `billing-webhook.ts`, `services/credits.ts`, `billing-usage.ts`) | **Rewrite** | Credit packs plus a free monthly allotment match the vision (`credits.ts:14-28`). But 1 credit = 1 token regardless of model, the balance is a mutable column (`workspaces.creditsBalance`) with no ledger, and `planId`/`stripeSubscriptionId` are leftovers of a removed subscription model (`migrations/0009_*`). Replace with a ledger metered from AI Gateway cost. |
| `packages/app` | **Rewrite, salvage pieces** | Worth keeping: the chat-interface ideas (replaced by AI Elements), template-picker, instruction-snippets, model-selector, the embed page and the API key settings. The rest is UI over deleted features. Two onboarding systems, a "prompt generator" and an agent-builder UI are premature now that the builder is the last step in the sequence. |
| `packages/tools` | **Delete ~90%, keep `security/ssrf.ts` + `http.ts`** | SQL, KV and R2 tools on platform bindings break tenancy. `sandbox.ts` is not a sandbox. Data/transform/validation/utility tools are lodash exposed to the LLM. Tools should come from MCP and Think extensions, which run in Dynamic Workers with a network allowlist. Keep `agent-builder.ts` as design input for a future "agent that builds agents" template, but not as code. |
| `packages/db` | **Rewrite schema, keep package** | Drizzle on D1 is right. Keep about 8 of the 37 tables (§3). |
| `packages/auth` | **Keep, modify** | The Better Auth + Drizzle adapter wiring is clean. Change providers and add bearer/JWT and organization plugins (§4). |
| `packages/config` | **Rewrite, salvage content** | Keep `templates.ts` (5 templates + 3 response styles) and `snippets.ts` as content. Delete the 1.3k-line `config.ts` object, `navigation.ts`, `content.ts`, and the unprovided Anthropic/OpenAI entries in `models.ts`. |
| `packages/types`, `packages/checks` | **Fold** | Merge into the owning package or one small `@hare/core`. Separate packages for `isString` are over-abstraction. |
| `packages/ui` | **Keep** | It's plain shadcn. |
| `packages/email` | **Keep (small)** | Invitation email. Password reset goes away if email/password goes away. |
| `packages/security` | **Delete** | 3.5k lines with no importers. |
| `packages/testing` | **Rewrite with the schema** | Factories follow the new tables. |
| `packages/sdk` (`hareai`) | **Delete + npm deprecate** | It re-exports the runtime being deleted. The vision's tier 3 needs a different, small `hare-connect` package. |
| `packages/cli`, `packages/docs` | **Delete** | No importers. Eject (tier 4) is a template repo later, not this scaffolder. |
| `scripts/` | **Trim** | Keep checks/catalog. Drop Tauri sync and custom lint unless still useful. |
| `todos/`, `tasks/`, `.ralph-tui/`, stale `docs/plans/` | **Delete** | They describe code that is going away. |

### Good ideas to preserve (as design input, not code)

- **Templates and response styles:** `packages/config/src/templates.ts` has customer-support,
  knowledge-base, sales, general and agent-builder templates plus precise/balanced/creative
  presets. These become hosted templates with full SDK settings.
- **Instruction snippets and conversation starters:** `config/src/snippets.ts` and
  `agents.conversationStarters`.
- **Agent versions:** `agent_versions` snapshots and rollback. This is the seed of the registry,
  versions and staged SDK upgrades the brief calls for.
- **Workspace tenancy:** workspace, member and invitation with roles (`db/src/schema/workspaces.ts`).
- **Embed:** `apps/web/public/widget.js`, `routes/embed/$agentId.tsx`, and the per-agent
  `allowedDomains`. Today it fails open: it allows any origin when the list is empty or the
  `Origin` header is missing (`embed-public.ts`, `isDomainAllowed`).
- **Hashed API keys:** prefix plus hash in `usage.ts:43` and `elysia/utils/api-key.ts`. This
  is good for server-to-server and for BYO-agent push.
- **SSRF helpers:** `tools/src/security/ssrf.ts` plus the webhook variant. Consolidate them
  (`todos/009`) and fix redirects (`todos/003`).
- **The agent-builder tool ideas:** validate config, suggest tools and export config
  (`tools/src/agent-builder.ts`). These are useful for the no-code builder that comes last.
- **Memory concept:** per-agent Vectorize memory (`api/services/vector-memory.ts`). Use Think
  context blocks first; Vectorize-backed recall becomes an optional extension.
- **AI Gateway plumbing:** `agent/src/providers/workers-ai.ts:79-93`. It needs tenant tagging
  and cache scoping (`todos/006`).

### Slop (named)

- **A hand-rolled agent loop in three copies:**
  - `HareAgent.handleChat`
  - `HareAgent.handleChatHTTP`
  - `edge-agent` via `api/routes/chat.ts` and `embed-public.ts`

  History lives in broadcast `state` and is truncated to 100 messages (`hare-agent.ts:808`).
  Think replaces all of it.
- **Two parallel conversation stores:** DO `state.messages` and D1 `conversations`/`messages`.
- **Model list fiction:** `models.ts` lists Claude and GPT, but only `workers-ai-provider` is
  wired.
- **Fake deploys:** the `deployments` table and `services/deployment.ts`.
- **Configured but unused rate limiters:** `RATE_LIMITER*` bindings in `wrangler.jsonc` and
  types in `types/src/cloudflare.ts:35-37`. No code calls them, and `elysia-rate-limit` is
  installed but not imported.
- **Dead packages:** `@hare/security`, `@hare/docs` and `@hare/cli`, plus the Hono deps left
  behind by the Elysia migration.
- **Over-packaged trivia:** `@hare/checks` and `@hare/types` as separate packages, and a
  1.3k-line config object.
- **Features with no UI:** workflows (5 tables + 453-line route), business-analytics,
  guardrails and conversation outcomes.
- **"Sandbox"** that is `new AsyncFunction` with regex filters, run in the platform isolate
  (`tools/src/sandbox.ts:415-470`).

## 3. Data model

D1 (`hare-db`, binding `DB`) with Drizzle. The schema is in `packages/db/src/schema/` and the
migrations are in `apps/web/migrations/0000…0013`. `wrangler d1 migrations apply` reads the
directory, not the drizzle journal. Both `0009_overrated_kabuki.sql` (creates `subscription`)
and `0009_watery_trauma.sql` (drops it) exist, and only the second is in
`meta/_journal.json`.

37 tables today:

| Table(s) | File | Verdict |
|---|---|---|
| `user`, `session`, `account`, `verification` | `auth.ts` | **Keep.** Better Auth core. |
| `workspaces` | `workspaces.ts` | **Keep as tenant/org.** Drop `stripeSubscriptionId`, `planId`, `currentPeriodEnd`. Move `creditsBalance`/`freeCreditsResetAt` to the ledger. If you adopt the Better Auth `organization` plugin, its `organization`/`member`/`invitation` tables replace all three workspace tables. This needs a data copy (§6). |
| `workspace_members`, `workspace_invitations` | `workspaces.ts` | **Keep** (or replace via the org plugin, as above). |
| `agents` | `agents.ts` | **Keep, reshape** into the registry row: id, tenant, slug, name, host class (`chat`/`voice`/`task`/`mcp`), harness, current version id, status. `instructions`/`model`/`config` move into versions. Drop `systemToolsEnabled` and `guardrailsEnabled`. |
| `agent_versions` | `agent-versions.ts` | **Keep, reshape.** Immutable JSON snapshot of all agent-level SDK settings (model, instructions, context blocks, compaction, MCP servers, schedules, voice, channels), extension bundle digest, and SDK version. |
| `api_keys` | `usage.ts` | **Keep.** Or use the Better Auth `apiKey` plugin. |
| `usage` | `usage.ts` | **Replace** with `credit_ledger` (tenant, delta, reason, gateway log id, model, meter type for tokens, voice minutes or DO time) plus a cached balance. |
| `user_preferences` | `user-preferences.ts` | Optional. Small. Keep only if the new UI needs it. |
| `conversations`, `messages` | `conversations.ts` | **Go.** Think owns the transcript in DO SQLite. |
| `deployments` | `deployments.ts` | **Go.** Fake. |
| `tools`, `agent_tools` | `tools.ts` | **Go.** Custom HTTP tools become MCP servers or extensions. |
| `knowledge_bases`, `documents`, `document_chunks`, `agent_knowledge_bases` | `knowledge-base.ts` | **Go** for now. Revisit as a template or extension. |
| `scheduled_tasks`, `schedule_executions` | `schedules.ts` | **Go.** Agent `schedule()` owns this. |
| `workflows`, `workflow_nodes`, `workflow_edges`, `workflow_executions`, `workflow_step_executions` | `workflows.ts` | **Go.** |
| `guardrails`, `guardrail_violations` | `guardrails.ts` | **Go.** |
| `webhooks`, `webhook_logs`, `webhook_deliveries` | `webhooks.ts`, `webhook-deliveries.ts` | **Go.** Signed inbound event intake (Tern-style) is a new, different table. |
| `audit_logs`, `activity_events` | `audit-logs.ts`, `activity-events.ts` | **Go.** A small `audit_log` can return later with the credential vault. |
| `message_feedback`, `conversation_outcomes` | `message-feedback.ts`, `conversation-outcomes.ts` | **Go.** |

New tables the lean core will need (not part of this audit's scope):
- `credit_ledger`
- per-agent channel/secret references and a credential vault (or Secrets Store references)
- `devices` (for push)
- per-tenant caps

## 4. Auth today and what changes

Today (`packages/auth/src/server.ts`):
- Better Auth 1.4.10 with the Drizzle SQLite adapter on the same D1.
- `emailAndPassword` enabled with `autoSignIn`. Password reset is sent through Resend
  (`@hare/email`).
- Google and GitHub social providers, each enabled only if its client id and secret are set
  (`:41-42`).
- Cookie sessions last 7 days, refresh daily, with a 5-minute cookie cache.
- `trustedOrigins` is `APP_URL` plus about 100 localhost ports when `APP_URL` is localhost.
- No Better Auth plugins. Tenancy is custom: the hand-written workspace tables, with workspace
  resolved per request from `X-Workspace-Id` in `api/src/elysia/context.ts` (409 lines).
- API keys are custom (`X-API-Key`, `elysia/utils/api-key.ts`).
- Agent WebSockets go through `/api/agent-ws` with session auth, and the Worker forwards them to
  the DO.

Changes:
1. **GitHub OAuth as the primary method.** Keep `github`. Decide whether Google and email/password
   go. If email/password goes, any existing password users need a path:
   - enable `accountLinking` with trusted provider `github` so the same verified email merges,
   - or keep email/password for existing rows only.
2. **Tenancy:** adopt the Better Auth `organization` plugin (orgs, members, invitations, active
   org on the session) instead of the custom workspace code. Every user gets a personal org on
   sign-up.
3. **Native apps (SwiftUI):**
   - Sign-in: `ASWebAuthenticationSession` → Better Auth GitHub sign-in → redirect to a universal
     link or custom scheme, which must be listed in `trustedOrigins`.
   - Then the `bearer` plugin, or better the `jwt` plugin with a JWKS endpoint, so the Worker
     verifies a token before `routeAgentRequest`. The DO never trusts the client.
   - Store the session in the Keychain and refresh it there.
   - Per-device push tokens go in a new `devices` table keyed to the user.
4. **Agent access:** the Worker authorizes (user → org → agent) before forwarding to the DO, and
   passes tenant and user as trusted headers or props. Public embed gets a separate signed,
   short-lived token per agent instead of the open endpoint.
5. **Tier 3 (BYO agent):** `hare-connect` verifies hare-issued JWTs (JWKS) inside the user's own
   Worker, and pushes to hare with a scoped API key.

## 5. Deploy and infra

`apps/web/wrangler.jsonc`: Worker `hare`, `main: ./src/server.ts`, compat date `2026-03-31`,
`nodejs_compat`. `APP_URL` is `https://hare.abbierman101.workers.dev`. It ships one Worker that
serves SSR, the API and the DOs.

| Binding | Today | Becomes |
|---|---|---|
| `DB` D1 `hare-db` | Everything | Auth, tenants, registry, versions, ledger. |
| `KV` | KV tool and misc | Drop unless the session cache or rate state needs it. |
| `R2` `hare-storage` | R2 tool and docs | Keep for extension bundles (by digest) and attachments. |
| `AI` | Only model provider | Keep for Workers AI models. All model calls go through the named gateway. |
| `BROWSER` | Browser tool | Drop now. Re-add as a metered capability later. |
| `VECTORIZE` `hare-memory` | Vector memory | Drop from core. The index stays in the account until deleted on purpose. |
| `RATE_LIMITER`, `_STRICT`, `_CHAT` (unsafe ratelimit) | **Unused** | Wire to auth and chat entry points, or delete. |
| `WORKER_SELF_REFERENCE` | Service self-binding | Drop if unused by the new code. |
| `AI_GATEWAY_ID=hare-gateway` | One gateway, untagged, cache can cross tenants (`todos/006`) | The single named project gateway is fine. Add tenant/agent metadata on every request, turn caching off or scope it per tenant, and feed the ledger from gateway logs. |
| DO `HARE_AGENT` → `HareAgent` | Hand-rolled agent | `HareChatAgent` (Think + withVoice). |
| DO `MCP_AGENT` → `HareMcpAgent` | McpAgent over the tool zoo | `HareMcpAgent` over agent-declared tools only. |
| — | — | New: `HareTaskAgent` (Agent), a `LOADER` (`worker_loaders`) binding for Think extensions and Dynamic Workers, and maybe Secrets Store. |
| DO migrations | `v1: new_sqlite_classes [HareAgent, HareMcpAgent]` | `v2: new_sqlite_classes` for new classes. Use `deleted_classes: [HareAgent]` only after the data decision in §6. Deleting a class destroys its storage. |
| Observability | logs/traces enabled, 10% / 1% sampling | Keep. Add tenant id to log context. |

`apps/web/wrangler.e2e.jsonc` is a local-only copy (`hare-e2e`, test secret inline) used by CI
(`.github/workflows/ci.yml:110`).

CI and deploy:
- `ci.yml`: lint, typecheck, e2e.
- `security-audit.yml`.
- **`db-migrate.yml` runs `wrangler d1 migrations apply hare-db --remote` on push to `main` when
  `apps/web/migrations/**` changes. It sets `continue-on-error: true` and uses the `production`
  environment secrets.**
- There is no deploy workflow, so deploys are manual (`bun run deploy`).

## 6. Risks of the rip-out

1. **Auto-applied production migrations.** Any `DROP TABLE` migration merged to `main` runs
   against prod D1 immediately, and failures are swallowed (`db-migrate.yml`). Gate it to
   `workflow_dispatch` (or delete it) **before** anything else, and take a D1 export before any
   drop.
2. **Live users: unknown, assume some.** Evidence of a public deployment:
   - production `APP_URL`
   - Stripe checkout (`routes/billing.ts:117`) and webhook routes
   - a free monthly allotment
   - a published `hareai` on npm

   Signs of low or no use:
   - substantive development ended 2026-04-10, with one test fix on 2026-12-06
   - the README is marketing copy
   - nothing in the repo mentions real users

   I did not query production (the brief forbids touching Cloudflare). **Someone needs to run a
   read-only count**:
   - `user` rows
   - `workspaces.creditsBalance > 0`
   - Stripe payments

   If any customer bought credits, their balance is money owed. Carry it into the ledger or
   refund it.
3. **Security exposure in the live code (fix or take down, independent of the revamp):**
   - **`sql_query` and `sql_execute` read and write platform D1.** `BLOCKED_TABLES` lists
     `users`, `sessions`, `accounts`, `verifications` (`tools/src/sql.ts:36-50`), but the real
     tables are `user`, `session`, `account`, `verification`. "Workspace isolation" only checks
     that the query text contains the substring `workspace` (`:145`). Any agent with system
     tools, and the MCP agent that registers all system tools (`mcp-agent.ts:103`), can
     plausibly read password hashes and OAuth tokens and see other tenants' rows. I did not
     run it.
   - **Public embed chat** (`embed-public.ts` `POST /agents/:id/chat`): unauthenticated, no
     credit check, no rate limit (the limiter bindings are unused). The allowlist fails open.
     Anyone who knows a deployed agent id can spend Workers AI on the platform's bill.
   - `sandbox.ts` evaluates user and LLM code in the platform isolate.
   - Shared gateway cache across tenants (`todos/006`).
   - Taking the production Worker down, or deploying a build without these tools, may be
     cheaper than fixing them.
4. **DO data loss.** `HareAgent` holds chat state (≤100 messages) in DO storage. A
   `deleted_classes` migration erases it. Think uses a different storage layout, so there is no
   in-place upgrade. Decide whether to export transcripts first; likely not worth it.
5. **Orphaned resources.** R2 `hare-storage` objects, Vectorize `hare-memory`, KV and the
   Stripe products stay until someone deletes them. List them for Andrew rather than deleting
   them from code.
6. **npm.** `hareai@0.1.0` is public. `npm deprecate` it with a pointer to the new project once
   the revamp has a name for tier 3. This needs Andrew's npm login.
7. **Auth continuity.** If email/password or Google is removed, existing accounts can't sign
   in unless they are linked (§4.1). Session cookies keep working across the rewrite as long as
   the Better Auth tables and secret stay the same.
8. **Build coupling.**
   - `@hare/config`, `@hare/types` and `@hare/checks` are imported by 40-76 files each.
   - `@hare/app` is imported by `apps/tauri` and `apps/web`.
   - The old `scripts/checks.ts` ran `tauri:sync-routes` (since replaced by native Bun/Turbo checks).
   - `@hare/testing` seeds expect the full schema, so tests break as tables leave the Drizzle
     schema.

   Delete tests with their feature, in the same commit.

## 7. Proposed deletion order

Each step is one small commit (🔥 unless noted). Each should pass `bun run typecheck`, `build`,
and the surviving unit tests before the next. Schema TS can leave the code long before any
`DROP` migration; D1 keeps the tables until the last step.

0. 🔧 **Safety first.**
   - Make `db-migrate.yml` manual-only and remove `continue-on-error`.
   - Remove `sql.ts`, `sandbox.ts`, `kv.ts` and `r2.ts` from `getSystemTools()` and the MCP agent.
   - Gate `embed-public` chat behind the agent's allowlist (fail closed) plus a rate limiter,
     or disable it.

   This is a hotfix-sized commit that could also ship to prod.
1. 🔥 **Remove dead code with no importers:**
   - `packages/security`, `packages/docs`, `packages/cli`
   - `todos/`, `tasks/`, `.ralph-tui/`
   - the leftover Hono deps

   Also remove `@hare/security` from the `apps/web` and `packages/api` dependency lists, and
   update `CLAUDE.md` and `README.md` (Hono → Elysia, the actual framework).
2. 🔥 **Remove Tauri:** `apps/tauri`, the root `tauri:*`/`build:tauri` scripts,
   `scripts/sync-tauri-routes.ts`, and the `sync-tauri` check.
3. 🔥 **Remove `packages/sdk`:**
   - the package
   - `apps/web/content/sdk` and the docs routes that import `hareai` examples
     (`apps/web/src/routes/docs/*`, `config/src/content.ts:78`)
4. 🔥 **Remove features with no UI, one commit each.** Each commit removes the route, schemas,
   services, `@hare/app` widgets/pages, tests and Drizzle schema files:
   - workflows
   - business-analytics + analytics
   - guardrails
   - knowledge-base
   - feedback + conversation outcomes
   - activity + audit-logs
   - outbound webhooks
   - dev seed
5. 🔥 **Remove fake deployments:** `services/deployment.ts`, the `deployments` schema and the
   deploy/rollback endpoints. Agent status becomes draft/active.
6. 🔥 **Shrink the tool zoo:** delete data, transform, validation, utility, ai, integrations,
   agent-control, delegate, search, browser and memory tools from `@hare/tools`. Keep `http.ts`
   and `security/ssrf.ts`. Remove the custom-tool executor, the `tools`/`agent_tools` schema
   and the tools pages.
7. ✨/🔥 **Swap the runtime.** This step is not pure deletion.
   - Add `HareChatAgent` (Think + withVoice, ported from Tern) under a new DO migration tag.
   - Route the agent WebSocket and the playground to it.
   - Then delete `HareAgent`, `edge-agent.ts`, `factory.ts`, `router.ts`, `tool-adapter.ts`,
     `memory.ts`, `providers/workers-ai.ts`, `api/routes/chat.ts`, `agent-ws` HTTP chat, the
     `conversations`/`messages` schema, and the schedule routes/tables.
   - Re-point embed at the new class with signed tokens.
   - Bump `agents` from 0.3.3 to current. That alone is a large upgrade, and could be its own
     commit first.
8. ♻️ **Billing:**
   - Replace `credits.ts` and the `usage` table with `credit_ledger`, fed by gateway metadata.
   - Keep Stripe checkout for credit packs only.
   - Drop the `planId`/subscription leftovers.
9. ♻️ **Auth:** GitHub-first, organization plugin (migrating workspaces → orgs), and the
   bearer/JWT plugin for native.
10. ♻️ **Collapse packages:**
    - fold `checks` and `types` into their users
    - split `config` into `templates` content plus the few constants that remain
    - merge `app` into `apps/web`
    - rewrite `testing` factories
11. 🗃️ **One explicit `DROP TABLE` migration** for every removed table, plus the `DO`
    `deleted_classes: [HareAgent]` migration. Before it runs:
    - production D1 export
    - the user/credit check from §6.2
    - Andrew's sign-off

    Apply it manually with `--remote`.
