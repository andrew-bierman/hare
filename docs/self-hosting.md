# Self-Hosting Hare

Hare is built to run on your own Cloudflare account as two Workers (`hare-web` and `hare-agents`) sharing one D1 database (`hare-db`) and Workers AI. Most of the config in the repo exists for the hosted service at `hare.biermancollective.com` and isn't needed to run your own copy.

> **Status:** Audit and plan (unit **H1** in [`docs/revamp/03-m1-plan.md`](revamp/03-m1-plan.md)). Today, self-hosting works manually with the steps below, but a few hosted defaults still get in the way (listed in [Gaps and hard failures](#gaps-and-hard-failures)).

## Complete Config Audit

Every binding, var, and secret referenced in `apps/hare-web/wrangler.jsonc`, `apps/hare-agents/wrangler.jsonc`, `apps/hare-web/src/**`, `apps/hare-agents/src/**`, `.dev.vars.example`, and `.github/workflows/**`.

### Workers bindings, vars, and secrets

| Name | Worker | Required or optional | What breaks / what's hidden without it | Hosted-only? |
| --- | --- | --- | --- | --- |
| `DB` (D1 binding, `hare-db`) | both | **Required** | Everything fails: auth, orgs, agents, model catalog, JWKS verification, ledger. | No |
| `AI` (Workers AI binding) | both | **Required** | No model catalog sync (`hare-agents/src/server.ts:14`, `hare-web/src/lib/catalog.server.ts:6`), no chat inference, no voice STT/TTS, no web search. Note: `hare-agents` sets `"remote": true` for local dev. | No |
| `HARE_AGENTS` (service binding) | `hare-web` | **Required** | `apps/hare-web/src/server.ts:9` unconditionally forwards `/agents/*` to `env.HARE_AGENTS.fetch(request)`. Browser chat WebSockets and MCP OAuth callbacks break without it. | No |
| `HareChat` (Durable Object) | `hare-agents` | **Required** | Hosts every agent thread (`Think` + `withVoice`). | No |
| `CF_VERSION_METADATA` | `hare-agents` | Optional | Version metadata read in `apps/hare-agents/src/hare-chat.ts:1439` for diagnostics/telemetry. | No |
| `BETTER_AUTH_SECRET` (secret) | `hare-web` | **Required** | `apps/hare-web/src/lib/auth.ts:122-123` throws `BETTER_AUTH_SECRET is not configured` on every auth request. | No |
| `BETTER_AUTH_URL` (var) | `hare-web` | **Required** | Sets Better Auth `baseURL`, `trustedOrigins`, cookie `secure` flag, OAuth redirect URI, and `/api/v1` audience (`apps/hare-web/src/lib/auth.ts:124,143,184,248`). Must match `HARE_WEB_ORIGIN`. | No (update to your domain) |
| `HARE_WEB_ORIGIN` (var) | `hare-agents` | **Required** | Connect-token `iss` and allowed browser `Origin` (`apps/hare-agents/src/authorize.ts:49-56` returns 403 if missing/mismatched); also used for MCP URL host check and OAuth `callbackHost` (`hare-agents/src/hare-chat.ts:864,893`). Must equal `BETTER_AUTH_URL`. | No (update to your domain) |
| `AI_GATEWAY_ID` (var) | `hare-agents` | **Required today** (should be optional in H1) | Unconditionally passed to `createAI` and `getGateway()` (`apps/hare-agents/src/hare-chat.ts:501,527`) and `webSearchTool` (`hare-chat.ts:1181`). Defaults to `"hare"`; model calls fail if that gateway doesn't exist in your account. | Partially (named gateway is for hosted spend/policy logs) |
| `GITHUB_CLIENT_ID` (var) | `hare-web` | Required today (optional after H1) | Together with `GITHUB_CLIENT_SECRET`, enables GitHub OAuth (`apps/hare-web/src/lib/auth.ts:163`). Without it, `socialProviders` is `{}` and no one can sign in because `emailAndPassword` is disabled (`auth.ts:154`). | No (bring your own OAuth app, or use email/password after H1) |
| `GITHUB_CLIENT_SECRET` (secret) | `hare-web` | Required today (optional after H1) | Same as `GITHUB_CLIENT_ID`. | No |
| `HARE_ADMIN_USER_IDS` (secret) | `hare-web` | Optional (needed for `/admin` & credit grants) | Passed to Better Auth's `admin({ adminUserIds })` plugin (`apps/hare-web/src/lib/auth.ts:241`). Without it, nobody is platform admin, so nobody can grant credits on `/admin` (which blocks chat while the balance gate is active). | No (hosted uses it to avoid granting admin via PR) |
| `HARE_ALLOWED_GITHUB_IDS` (var) | `hare-web` | Optional | Comma-separated numeric GitHub IDs allowed to sign in when `HARE_LAUNCHED` is not `"true"` (`apps/hare-web/src/lib/auth.ts:84`). Currently hardcoded to `"94939237"` (`andrew-bierman`). | Yes (hosted invite-only gate) |
| `HARE_LAUNCHED` (var) | `hare-web` | Optional | When `"true"`, opens GitHub sign-up to anyone and shows pricing on `/` (`apps/hare-web/src/lib/auth.ts:79`, `apps/hare-web/src/lib/landing.server.ts:57`). Defaults to `"false"`. | Yes (hosted launch & pricing flag) |
| `HARE_ENV` (var) | `hare-agents` | Optional | Tags AI Gateway log entries (`apps/hare-agents/src/hare-chat.ts:476`). Defaults to `"production"`. | Yes |
| `HARE_WEB_SEARCH_MICRO_USD` (var) | `hare-agents` | Optional | Flat per-call cost of `web_search` in micro-USD (`apps/hare-agents/src/hare-chat.ts:1189`). Defaults to `"250"` (Ceramic list price through AI Gateway). **Note:** there is no separate Ceramic or web search API key — web search runs through the `AI` binding and `AI_GATEWAY_ID`. | Yes (hosted billing markup/cost) |
| Cron triggers (`0 */6 * * *`, `5 * * * *`) | `hare-agents` | Optional | `0 */6 * * *` refreshes `model_catalog` (also refreshed on demand by `hare-web`). `5 * * * *` runs the hourly ledger reconcile (`apps/hare-agents/src/server.ts:10,27-30`). Without the reconcile cron, the app still works. | Reconcile cron is hosted-only; catalog cron is nice-to-have |
| `CF_ACCOUNT_ID` (secret) | `hare-agents` | Optional | Enables the AI Gateway GraphQL cost check inside the hourly reconcile (`apps/hare-agents/src/reconcile.ts:9,34`). Without it, reconcile skips gateway costs and checks only the ledger balance invariant. | Yes |
| `CF_ANALYTICS_TOKEN` (secret) | `hare-agents` | Optional | Cloudflare API token with Account Analytics Read, paired with `CF_ACCOUNT_ID` (`apps/hare-agents/src/reconcile.ts:11,34`). | Yes |

### CI, native app, and planned secrets (not needed by self-hosters)

| Name | Where | Required or optional | What breaks / what's hidden without it | Hosted-only? |
| --- | --- | --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | `.github/workflows/db-migrate.yml:37` | Optional (CI only) | Automated remote D1 migration workflow won't run. Self-hosters can run `wrangler d1 migrations apply DB --remote` directly. | No (CI convenience) |
| `CLOUDFLARE_ACCOUNT_ID` | `.github/workflows/db-migrate.yml:38` | Optional (CI only) | Same as above. | No (CI convenience) |
| `APP_STORE_CONNECT_API_KEY_ID` | `.github/workflows/hare-apple-testflight.yml:4` | Optional (iOS/macOS TestFlight) | Only used to upload `apps/hare-apple` to TestFlight. | Yes |
| `APP_STORE_CONNECT_ISSUER_ID` | `.github/workflows/hare-apple-testflight.yml:5` | Optional (iOS/macOS TestFlight) | Same as above. | Yes |
| `APP_STORE_CONNECT_API_KEY_BASE64` | `.github/workflows/hare-apple-testflight.yml:5` | Optional (iOS/macOS TestFlight) | Same as above. | Yes |
| APNs `.p8` key *(planned, S4)* | `hare-agents` | Optional (future) | Native push notifications for fired reminders/background replies. | Yes |
| `BYOK_KEK` *(planned, A9)* | both Workers | Optional (future) | Envelope-encryption key for per-org third-party provider keys (`anthropic/*`, `openai/*`, `google/*`). | No (only if you enable BYOK) |
| Stripe keys *(planned, B1)* | `hare-web` | Optional (future) | Prepaid credit checkout and webhooks. Not in the codebase yet. | Yes |

### Notes on specific items

- **Connect-token signing keys:** No secret to manage. Better Auth's `jwt()` plugin generates and stores an EdDSA keypair in the D1 `jwks` table automatically; `hare-agents` verifies tokens directly against that table (`apps/hare-agents/src/authorize.ts:64`).
- **Ceramic / web search keys:** None. `webSearchTool` uses `this.getAIBinding()` and `this.env.AI_GATEWAY_ID` (`apps/hare-agents/src/hare-chat.ts:1181`).
- **Native app OAuth (`hare-apple`):** Automatically seeded in the `oauth_client` table on first `/oauth2/*` request (`apps/hare-web/src/lib/auth.ts:34-61`); no env vars needed.

## Minimum Self-Host

The smallest config needed for one person to sign in, create an agent, and chat:

1. **D1 database (`DB`)** — one shared database with `packages/data/migrations` applied.
2. **Workers AI binding (`AI`)** — powers model catalog sync, chat inference, voice STT/TTS, and web search.
3. **Service binding (`HARE_AGENTS`)** — connects `hare-web` to `hare-agents` (same account).
4. **`BETTER_AUTH_SECRET`** — random secret string (e.g. `openssl rand -hex 32`).
5. **Origin vars** — `BETTER_AUTH_URL` on `hare-web` and `HARE_WEB_ORIGIN` on `hare-agents` (both set to your `hare-web` URL).
6. **AI Gateway (`AI_GATEWAY_ID`)** — required *today* until H1 makes it optional (create a gateway named `hare` in your Cloudflare dashboard, or change the var).
7. **Sign-in credentials** — `GITHUB_CLIENT_ID` + `GITHUB_CLIENT_SECRET` *today* until H1 enables email/password fallback when no GitHub app is configured.

### Gaps and hard failures

Each place where a missing or hosted-only config currently blocks a self-hoster:

| Gap / hard failure | Location | Impact | H1 fix |
| --- | --- | --- | --- |
| Email + password sign-in is disabled | `apps/hare-web/src/lib/auth.ts:154`, `apps/hare-web/src/components/login-form.tsx:16-39` | Without a GitHub OAuth app (`GITHUB_CLIENT_ID` + `GITHUB_CLIENT_SECRET`), nobody can sign in. | Automatically enable Better Auth `emailAndPassword` when `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET` are unset, and show an email/password form on `/sign-in`. |
| Invite-only allowlist hardcoded to hosted owner | `apps/hare-web/wrangler.jsonc:15,17`, `apps/hare-web/src/lib/auth.ts:79,84,91-120` | New self-hosters are locked out on GitHub sign-in until they edit `HARE_ALLOWED_GITHUB_IDS` or set `HARE_LAUNCHED="true"`. | Default self-host config to allow first sign-up (or open sign-up with email/password), and remove the hardcoded hosted ID from the template. |
| Zero-balance gate blocks chat | `packages/data/src/schema.ts:73`, `apps/hare-web/src/lib/connect-token.ts:52-53` | New orgs start with `balance_micro_usd = 0`. `connectToken` returns HTTP 402 (`This organization is out of credit.`) until an admin grants credits. | In self-host mode (no billing / Stripe), either skip the balance gate or auto-grant starter credits to the first org. |
| No automatic first-user admin | `apps/hare-web/src/lib/auth.ts:241` | Without `HARE_ADMIN_USER_IDS`, nobody can open `/admin` to grant credits or manage orgs. | When `HARE_ADMIN_USER_IDS` is empty and the `user` table has 0 rows, grant `admin` role to the first user who signs up. |
| `AI_GATEWAY_ID` passed unconditionally | `apps/hare-agents/src/hare-chat.ts:501,527,1181` | Model calls and `web_search` fail if the named gateway doesn't exist in the self-hoster's account. | When `AI_GATEWAY_ID` is unset, call Workers AI directly without a gateway ID (and hide gateway reconcile UI with a hint). |
| `HARE_WEB_ORIGIN` unguarded in `new URL(...)` | `apps/hare-agents/src/hare-chat.ts:864` | Throws `TypeError` when validating MCP server URLs if `HARE_WEB_ORIGIN` is unset or invalid. | Guard and return a clear config error (or validate at startup). |
| `HARE_WEB_SEARCH_MICRO_USD` yields `NaN` if unset | `apps/hare-agents/src/hare-chat.ts:1189` | `Number(undefined)` produces `NaN` during web-search charging. | Default to `0` (or `250`) when unset, and skip charging when metering is disabled. |
| Hardcoded hosted values in `wrangler.jsonc` | `apps/hare-web/wrangler.jsonc:11,13,15,23`, `apps/hare-agents/wrangler.jsonc:12,14,24` | Forkers get `hare.biermancollective.com`, Andrew's `database_id`, `GITHUB_CLIENT_ID`, and `HARE_ALLOWED_GITHUB_IDS`. | Provide a `bun run setup` script that creates D1, writes IDs/origins, applies migrations, and generates secrets. |

### Proposed Better Auth fallback (for H1)

When either `GITHUB_CLIENT_ID` or `GITHUB_CLIENT_SECRET` is missing in `createAuth(env)`:
- Enable `emailAndPassword: { enabled: true }` automatically in `apps/hare-web/src/lib/auth.ts`.
- Optionally disable sign-up after the first user is created (unless `HARE_LAUNCHED === 'true'`), so a single-user self-host is locked down automatically after initial setup.
- Pass `githubConfigured: Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET)` to `/sign-in` so `LoginForm` renders email/password when GitHub isn't configured (and GitHub when it is, or both if configured).

## Step-by-Step Deployment

Self-hosting today (using `wrangler deploy` or Cloudflare Workers Builds):

1. **Fork the repository** on GitHub and clone your fork.
   ```sh
   bun install --frozen-lockfile
   ```

2. **Create a D1 database** in your Cloudflare account:
   ```sh
   bunx wrangler d1 create hare-db
   ```
   Copy the returned `database_id` into both `apps/hare-web/wrangler.jsonc` and `apps/hare-agents/wrangler.jsonc`.

3. **Create an AI Gateway** (required today) in the Cloudflare dashboard named `hare` (or pick a name and update `AI_GATEWAY_ID` in `apps/hare-agents/wrangler.jsonc`). Keep caching off and metadata logging on.

4. **Update hosted vars** in both `wrangler.jsonc` files:
   - `apps/hare-web/wrangler.jsonc`: set `BETTER_AUTH_URL` to your `hare-web` URL (e.g. `https://hare-web.<your-subdomain>.workers.dev` or a custom domain). Set `GITHUB_CLIENT_ID` and `HARE_ALLOWED_GITHUB_IDS` (your numeric GitHub user ID from `https://api.github.com/users/<you>`), or set `HARE_LAUNCHED` to `"true"` to allow any GitHub account.
   - `apps/hare-agents/wrangler.jsonc`: set `HARE_WEB_ORIGIN` to the exact same URL as `BETTER_AUTH_URL`.

5. **Apply D1 migrations:**
   ```sh
   bunx wrangler d1 migrations apply DB --remote -c apps/hare-web/wrangler.jsonc
   ```

6. **Set required secrets** on `hare-web`:
   ```sh
   bunx wrangler secret put BETTER_AUTH_SECRET -c apps/hare-web/wrangler.jsonc
   # Generate one with: openssl rand -hex 32

   bunx wrangler secret put GITHUB_CLIENT_SECRET -c apps/hare-web/wrangler.jsonc
   ```
   *(Optional: also set `CF_ACCOUNT_ID` and `CF_ANALYTICS_TOKEN` on `hare-agents` if you want the hourly AI Gateway cost reconciliation.)*

7. **Deploy both Workers** (`hare-agents` **must** go first so the `HARE_AGENTS` service binding resolves):
   ```sh
   bunx wrangler deploy -c apps/hare-agents/wrangler.jsonc
   bun run --filter hare-web build
   bunx wrangler deploy -c apps/hare-web/wrangler.jsonc
   ```
   *(Alternatively, connect your fork to Cloudflare Workers Builds with the build/deploy commands in [`docs/revamp/03-m1-plan.md`](revamp/03-m1-plan.md) §9.)*

8. **First sign-in becomes admin:**
   - Sign in once on your deployed URL to create your user row.
   - *Today:* look up your user ID in D1 (`SELECT id FROM user;`) and set it as a secret:
     ```sh
     bunx wrangler secret put HARE_ADMIN_USER_IDS -c apps/hare-web/wrangler.jsonc
     ```
     Then open `/admin` and grant credits to your personal org so `connectToken` allows chatting.
   - *After H1:* the first account created on an empty `user` table automatically receives the `admin` role, and self-host mode skips (or pre-seeds) the zero-balance gate.

## "Deploy to Cloudflare" Button Evaluation

Checked against Cloudflare's docs (`https://developers.cloudflare.com/workers/platform/deploy-buttons/`, verified via `index.md`):

**Verdict: Not viable as-is for this monorepo.**

What works:
- Automatic provisioning of D1, Durable Objects, and Workers AI from `wrangler.jsonc`.
- Secret prompts read from `.dev.vars.example` / `.env.example` and binding descriptions from `package.json` (`"cloudflare": { "bindings": { ... } }`).
- Running D1 migrations in a `deploy` script using the binding name (`wrangler d1 migrations apply DB --remote`).

Why it doesn't work for Hare today (documented limitations):
1. **Multi-worker monorepos aren't deployed together:** Cloudflare's docs explicitly state that a monorepo with multiple Workers will not be deployed together—you need a separate button per Worker, and users must manually create each Worker.
2. **Subdirectories must be self-contained:** Using a URL pointing to `apps/hare-web` or `apps/hare-agents` treats that directory as the root of the cloned repo. Builds fail because both apps depend on workspace packages (`@hare/data`, `@hare/definition`, `@hare/kit`, `@hare/templates`).
3. **Cross-worker ordering & shared D1:** `hare-web` has a service binding (`HARE_AGENTS`) requiring `hare-agents` to exist first, and both Workers must bind the **same** D1 database ID (not two separate auto-provisioned databases).

**What would be needed to make a button work:**
- Either wait for Cloudflare to support multi-worker monorepos in Deploy to Cloudflare buttons, **or**
- Publish a separate, flattened single-Worker self-host template repo (bundling `hare-web`, `HareChat`, and workspace packages into one Worker with one `wrangler.jsonc` and no hardcoded `database_id`), keeping the two-Worker split for hosted production.
