# Hare revamp: target architecture

Status: draft for Andrew, 2026-12-20. Grounded in `agents` 0.37.1, `@cloudflare/think` 0.26.0 and `ai` 7.1
(the versions Tern pins), the agents repo clone at `~/.cache/brainstorm/agents-src`, Tern at `~/Code/tern/src`,
and the Cloudflare docs as of December 2026.

How to read the citations:

- `agents-src:` paths are relative to `~/.cache/brainstorm/agents-src`.
- `tern:` paths are relative to `~/Code/tern/src`.
- `CF:` marks a developers.cloudflare.com page.
- **[unverified]** marks claims I did not confirm in source or docs.

## 0. Findings that change the plan

These are the facts that shape the rest of this doc. Each needs a decision or a correction.

1. **A Think instance holds exactly one conversation.** "Putting every conversation in one Durable Object would
   serialize all of a user's turns" (agents-src: `docs/think/multi-chat.md:16-20`).
   - So "one DO per tenant agent" really means one DO per (agent, conversation).
   - v1 keeps Tern's model: one endless thread per (agent, user). Multi-thread uses Think's directory pattern later.
2. **`McpAgent` is deprecated.** The current path is `createMcpHandler(factory)` from `agents/mcp/server`, on MCP SDK
   v2. It is stateless, and per-user state lives in an Agent the tool calls
   (agents-src: `docs/agents/mcp-servers.md:1-20, 98-116, 277-293`).
   - The "MCP server agent" host class becomes a stateless handler in front of the tenant's agent DO. It is not a
     DO class of its own.
3. **Think's extension loader sets no CPU or subrequest limits.**
   - `loadInWorker` passes `compatibilityDate: "2025-06-01"`, `nodejs_compat`, `env`, and `globalOutbound`, but no
     `limits` and no `tails` (agents-src: `packages/agents/src/harness/think/extensions/in-worker.ts:71-105`).
   - Hooks get `hookTimeout = 5000` ms (agents-src: `packages/think/src/think.ts:1121`), but tool `execute` gets no
     CPU cap.
   - Hare has to add limits itself (§4).
4. **Extension source is one JS expression, not a module.** Think wraps it as `const __ext = (${source})` (agents-src:
   `packages/think/src/extensions/released.ts:421-446`), so npm dependencies must be bundled into an IIFE expression.
5. **Every code deploy resets the DOs it reaches.** A DO "will only be reset when it is assigned a different
   version" (CF: `workers/versions-and-deployments/gradual-deployments/with-durable-objects`).
   - So the web app must not live in the Worker that hosts the agent DOs, or every UI deploy restarts every live agent.
   - Split into two Workers (§1).
6. **AI Gateway spend limits are deprecated in favor of Policies.**
   - Policies keep metadata-scoped budgets with "split by value", and up to 10 custom metadata entries per request
     (CF: `ai-gateway/features/spend-limits`, changelog 2026-11-30).
   - That gives hare a gateway-side per-tenant hard cap as a backstop to its own ledger.
7. **Think is still marked Experimental** (agents-src: `docs/think/index.md:1`). Its storage migrations are
   forward-only, and rollback is unsupported (`docs/think/index.md:1002-1010`).

## 1. System topology

```
             ┌──────────────── hare-web (Worker, TanStack Start) ────────────────┐
 browser ──▶ │ SSR UI · /api/* (registry, ledger reads) · Better Auth · JWKS     │
 iOS app ──▶ │ /oauth/* (PKCE) · /v1/push (BYO) · /v1/connect-token              │
             └──────┬───────────────┬───────────────────────────┬────────────────┘
                    │ D1 hare_db    │ service binding (RPC)     │ R2 hare_blobs
                    ▼               ▼                           ▼
             ┌──────────────── hare-agents (Worker, DO host) ────────────────────┐
 clients ──WS▶ /agents/{class}/{instance}  (routeAgentRequest + onBeforeConnect)  │
 webhooks ─▶ │ /hooks/{agentId}/{source}  (verify at edge, then DO RPC)          │
 MCP clients▶│ /mcp/{agentId}             (createMcpHandler → tenant DO)         │
             │ DO classes: HareChat = withVoice(Think) · HareTask = Agent        │
             │             HareLedger = Agent (one per tenant)                   │
             │ exports: HostBridgeLoopback, HareEgress (extension gateway)       │
             │ bindings: AI, LOADER (worker_loaders), D1, R2, ANALYTICS (AE)     │
             └──────┬──────────────────────────────┬─────────────────────────────┘
                    │ getModel() string + getGateway│ LOADER.get(id, code)
                    ▼                               ▼
          AI Gateway "hare-prod"            Dynamic Workers (extension code, sandboxed)
          metadata {tenant,agent,…}         globalOutbound = HareEgress / null
```

### Resources

- **Two Workers.**
  - `hare-web` deploys often and holds no DO classes.
  - `hare-agents` holds every DO class and deploys rarely and gradually.
  - `hare-web` reaches agents through a service binding and `getAgentByName`.
  - Clients open WebSockets to `hare-agents` directly, on a separate hostname such as `agents.hare.…`.
- **D1 `hare_db`** is the registry and auth store, not the hot path. Tables:
  - Better Auth tables.
  - `tenants`.
  - `agents`: id, tenant_id, host_class, template_id, active_version, status, kind (hosted|byo), sdk_version,
    storage_version.
  - `agent_versions`: immutable resolved definition JSON, schema version, extension digest.
  - `conversations`: agent_id, principal_id, do_name.
  - `byo_agents`: base_url, card, verification.
  - `devices`: user_id, platform (apns|webpush), token, agent filters.
  - `ledger_daily`: rollup mirror for reporting.
- **R2 `hare_blobs`** holds:
  - extension bundles, keyed by content digest (`ext/{digest}.js` plus `manifest.json`);
  - skill sources;
  - conversation exports.
- **KV is not needed in v1.** D1 reads on DO wake are fine at this scale. Add KV only if registry reads become hot.
- **AI Gateway: one named gateway per environment** (`hare-prod`, `hare-staging`), never `default`.
  - Every model request carries `cf-aig-metadata` with `tenant`, `agent`, `conv`, `turn`, `env`, and `plan`. That is
    6 of the 10 allowed entries; values must be scalars.
  - Think sets it through `getGateway(model) → { id, metadata }` (agents-src: `docs/think/index.md:425-455`).
  - This only works when `getModel()` returns a **string**. Tern returns a `LanguageModel` built with `createAI`, so
    hare switches to strings plus `getGateway`.
  - Gateway Policies give a per-tenant daily budget (split by `tenant`) and a global budget. These are the backstop,
    not the primary cap.
- **Analytics Engine** (`ANALYTICS`) stores per-tenant operational events (§10).
- **DO naming.** All names are deterministic, so routing never needs a lookup to find the instance:
  - Chat or task conversation: `{agentId}.{principalId}`, for example `agt_01JF….usr_01JE…`.
  - Agent-level singleton work (schedules, event intake for task agents): `{agentId}._`.
  - Ledger: `HareLedger` named `{tenantId}`.

### Dynamic Workers: what they can and cannot do

| Can | Cannot / limit |
| --- | --- |
| Run code loaded at runtime from `modules` (JS, CJS, WASM, JSON) with chosen compat flags (workers-types `WorkerLoaderWorkerCode`) | Declare their own DO classes or bindings. The only durable state is a **facet** the host DO creates, with no own alarm and "a broken facet breaks the whole actor" (agents-src: `docs/agents/sub-agents.md`). Hare does not use facets in v1 |
| Receive capabilities as `env`: structured-clone data plus service bindings, including `ctx.exports.X({props})` loopbacks scoped per tenant (CF: `dynamic-workers/usage/bindings`) | Hold raw platform bindings (AI, D1, R2) unless we pass them. Hare passes only RPC wrappers |
| Have all `fetch()`/`connect()` blocked (`globalOutbound: null`) or routed through our own entrypoint (CF: `dynamic-workers/usage/egress-control`) | Inherit unrestricted network. Hare never leaves `globalOutbound` undefined |
| Take per-load or per-entrypoint `limits: { cpuMs, subRequests }`; the lower of the two applies (CF: `dynamic-workers/usage/limits`) | Exceed concurrency limits: a DO may have **10** distinct DWs in flight, a Worker request **4** (CF: `dynamic-workers/platform/limits`) |
| Stay warm and be billed by unique id+code through `LOADER.get(id, cb)` | Be free at scale: 1,000 unique DWs/month included, then $0.002 per DW per day, billed since 2026-05-26; CPU and requests at Workers Standard rates (CF: `dynamic-workers/pricing`) |
| Report logs through `tails` / `streamingTails` | Exceed the memory limit. 128 MB per isolate like Workers is **[unverified]** for DWs. Startup-time limit is **[unverified]** |

## 2. Host classes and per-agent config

One `hare-agents` deployment exports a fixed set of classes. Tenants never add classes. An agent's host class is
chosen when the agent is created and never changes, because storage layouts differ.

| Host class | Base | Used for | Notes |
| --- | --- | --- | --- |
| `HareChat` | `withVoice(Think)` | Chat and voice agents (default) | Tern's class, generalized. Voice is gated by config: `onCallStart` rejects when `voice.enabled` is false |
| `HareTask` | `Agent` | Event and task agents: webhook in, one-shot run, notify | Uses `this.schedule`, `this.queue`, `runFiber`, and AI SDK `generateText` with the same gateway and ledger hooks. No transcript UI |
| MCP server | `createMcpHandler` (stateless) | Expose an agent's tools to outside MCP clients | Route `/mcp/{agentId}`. The factory builds an `McpServer` whose tools call `getAgentByName(env.HareChat, "{agentId}._")` RPC methods. Auth uses the hare OAuth provider (§7). Replaces deprecated `McpAgent` |
| `HareLedger` | `Agent` | One per tenant: balance, holds, caps | §8 |

Harness choice stays behind the client protocol (§6). Think is the only harness in v1. Pi
(`agents/harness/pi`) and OpenCode (`agents/harness/opencode`) are experimental, and Pi's storage is forward-only.
Revisit them after v1.

### How one Worker serves every tenant

`hare-agents` `fetch` does the following:

1. Calls `routeAgentRequest(req, env, { onBeforeConnect: authorize, onBeforeRequest: authorize })`. The hooks receive
   the router-resolved `{ className, name }` before the DO wakes (agents-src: `docs/agents/routing.md:690-724`).
2. `authorize` verifies the connect token (§7) and requires `claims.cls === className && claims.do === name`.
3. `/hooks/*` verifies signatures at the edge, as Tern does (tern: `server.ts:56-76`).
4. `/mcp/*` goes to the MCP handler.

Nothing else is routable.

### Config loading (generalizing Tern's core)

Tern keeps settings as a `configure()` blob over defaults (tern: `agent/tern.ts` `settings()`/`updateSettings()`).
Hare keeps that mechanism, but the source of truth moves to the registry:

- **On publish:**
  1. `hare-web` writes `agent_versions` (immutable) and sets `agents.active_version`.
  2. It calls `applyDefinition(versionId, def)` RPC on every live conversation DO listed in `conversations`, through a
     Queue with bounded fan-out.
  3. Each DO does `this.configure({ versionId, def })`, re-applies runtime settings, and calls
     `context.refreshSystemPrompt()`.
- **On wake (`onStart`):** the DO reads `agents.active_version` from D1. That is one read per wake. If its cached
  version differs, it pulls the new one. A missed publish fan-out therefore heals itself.
- **Each Think override reads the cached definition `def`:**

| Think hook / field | Driven by | Source |
| --- | --- | --- |
| `getModel()` | `def.model.id` (string) | `docs/think/index.md:397` |
| `getGateway()` | `{ id: env.GATEWAY_ID, metadata: { tenant, agent, conv, turn: activeTurn?.requestId, env, plan } }` | `:425-455` |
| `getSystemPrompt()` | `def.instructions` | `:400` |
| `configureContext()` | `def.context.blocks[]`: label, description, maxTokens, writable; plus memory | `lifecycle-hooks.md:96` |
| `configureSession(s)` | `s.onCompaction(createCompactFunction({summarize via def.session.compaction.model, keepRecentTokens})).compactAfter(triggerTokens)`, as Tern does | tern: `agent/tern.ts` |
| `contextOverflow`, `waitForMcpConnections`, `maxSteps`, `sendReasoning`, `chatStreamStallTimeoutMs`, `truncationStep`, `mediaEviction`, `messageConcurrency` | Set as instance fields in `#applyRuntimeSettings()`, as Tern does. `maxSteps` is clamped to the plan cap | `docs/think/index.md:393-424` |
| `includeMcpTools` | `def.mcp.exposeTools` (default true) | `:456-469` |
| `getTools()` | Built-ins hare implements (push notify, user-ui render) plus `extensionManager.getTools()` | `tools.md:106` |
| `beforeTurn(ctx)` | Ledger reserve; cap check and fallback model; tool result cap; `activeTools` filtered by `def.tools.allow`; workspace tools hidden unless enabled (Tern `#turnTools`) | `lifecycle-hooks.md:135-208` |
| `beforeToolCall` | `def.tools.approvals` (block or require approval); per-turn tool-call budget | `lifecycle-hooks.md:479` |
| `onStepFinish` / `onStepEnd` | Ledger charge (Tern `recordStep`) | `:649` |
| `onChatResponse` | Ledger settle; push for event turns (Tern) | `:762` |
| `getScheduledTasks()` | `def.schedules[]` → `{ schedule, timezone, prompt }` | `docs/think/index.md:793-830` |
| `configureChannels()` | `def.channels` (web and voice policy; messengers later, credentials from the vault) | `docs/think/channels.md:19-80` |
| `extensionLoader` / `getExtensions()` | `LimitedLoader(env.LOADER, plan)` plus the agent's extension from R2 by digest (§4) | `tools.md:455-520` |
| `fetchTools` | `def.tools.fetch.allow` hosts (allowlisted, read-only) | `docs/think/index.md:415` |
| voice `tts` / `createTranscriber()` / `afterTranscribe` | `def.voice.*` (Tern pattern) | tern: `agent/tern.ts` |

Tern code moves over nearly as is: the raw history pager, redaction, the event queue and drain, push, tool-result
capping, and the voice bridge. Three things change:

- `getModel` returns a string plus `getGateway`.
- Settings come from the definition, not from `@callable` setters. Callables remain only for per-conversation state:
  memory, history, MCP OAuth, push subscription.
- `configuredSecrets()` reads the tenant's vault refs.

## 3. Agent definition schema

The package is `@hare/agent-schema` (zod 4). It is versioned by `schema: "hare.agent/v1"`. Older versions are
migrated on read through a chain (`v1→v2`) of pure functions. Stored versions are never rewritten. The JSON Schema for
the UI comes from `z.toJSONSchema()`, with `.meta({ ui: … })` hints. A template is
`{ id, version, title, description, definition: DeepPartial<AgentDefinition>, locked: JsonPointer[], requiredSecrets }`.
An agent's version is template ⊕ overrides, resolved and validated, then stored whole.

```ts
const ModelRef = z.string().regex(MODEL_ID); // "@cf/…" or "vendor/model"; must be in the platform catalog
const SecretRef = z.object({ vault: z.string() }); // never a raw value in the definition

const Common = z.object({
  schema: z.literal("hare.agent/v1"),
  name: z.string().min(1).max(80),
  description: z.string().max(500).default(""),
  harness: z.literal("think").default("think"), // later: "pi"
  model: z.object({
    id: ModelRef,
    fallbackId: ModelRef.optional(), // capped event turns and compaction (Tern eventFallbackModel)
    temperature: z.number().min(0).max(2).optional(),
    maxOutputTokens: z.number().int().positive().optional(), // clamped to plan
    reasoningEffort: z.enum(["low", "medium", "high"]).optional(),
  }),
  instructions: z.string().max(32_000),
  context: z.object({
    memory: z.object({ enabled: z.boolean(), maxTokens: z.number().int().max(16_000) }),
    blocks: z.array(z.object({ label, description, maxTokens, writable: z.boolean(), initial: z.string() })).max(8),
  }),
  session: z.object({
    compaction: z.object({ triggerTokens, keepRecentTokens, model: ModelRef.optional() }),
    overflowGuardTokens: z.number().int().min(0), // 0 = off → contextOverflow.proactive
    truncationStep: z.number().int().min(1).max(32).default(8),
    mediaEviction: z.boolean().default(true),
  }),
  loop: z.object({
    maxSteps: z.number().int().min(1).max(50), // clamped to plan cap
    sendReasoning: z.boolean().default(true),
    stallTimeoutMs: z.number().int().min(0).max(300_000).default(120_000),
    maxToolResultChars: z.number().int().max(64_000).default(8_000),
    messageConcurrency: z.enum(["queue", "latest"]).default("queue"), // [unverified] exact enum
  }),
  tools: z.object({
    workspace: z.boolean().default(false),
    fetch: z.object({ allow: z.array(HostPattern).max(20) }).optional(),
    allow: z.array(z.string()).optional(), // activeTools filter
    approvals: z.record(z.string(), z.enum(["always", "never"])).default({}),
  }),
  mcp: z.object({
    servers: z.array(z.object({ name, url: z.url(), auth: z.enum(["oauth", "none"]).or(z.object({ header: z.string(), secret: SecretRef })) })).max(10),
    connectTimeoutMs: z.number().int().max(15_000).default(5_000),
    exposeTools: z.boolean().default(true), // includeMcpTools
  }),
  schedules: z.array(z.object({ id, schedule: z.string(), timezone: z.string().optional(), prompt: z.string() })).max(10),
  timezone: z.string().default("UTC"),
  events: z.array(z.object({ id, verify: z.literal("hmac-sha256"), secret: SecretRef, header: z.string(), maxPerMinute: z.number().int().max(600) })).max(10),
  extension: z.object({ digest: z.string(), permissions: ExtensionPermissions }).optional(), // §4
  limits: z.object({ dailyCapUsd: z.number().min(0), perTurnMaxUsd: z.number().min(0), eventsOverCap: z.enum(["fallback", "drop"]) }),
  notify: z.object({ pushOnEventTurns: z.boolean().default(true) }),
});

const ChatHost = Common.extend({
  host: z.literal("chat"),
  voice: z.object({
    enabled: z.boolean().default(false),
    stt: z.enum(["flux", "nova-3"]).default("flux"),
    tts: z.object({ provider: z.literal("workers-ai"), speaker: z.enum(TTS_SPEAKERS) }),
    minTranscriptChars: z.number().int().default(2),
  }),
  channels: z.object({
    web: z.object({ instructions: z.string().optional() }),
    voice: z.object({ instructions: z.string().optional(), maxTurns: z.number().int().optional() }),
    // later: telegram/slack via messengerChannel(), credentials as SecretRef
  }),
});
const TaskHost = Common.extend({
  host: z.literal("task"),
  output: z.object({ push: z.boolean(), webhook: z.object({ url: z.url(), secret: SecretRef }).optional() }),
  retries: z.object({ maxAttempts: z.number().int().max(5).default(3) }),
});
const McpExposure = z.object({ enabled: z.boolean(), tools: z.array(z.string()) }); // on any host
export const AgentDefinition = z.discriminatedUnion("host", [ChatHost, TaskHost]).and(z.object({ mcpServer: McpExposure.optional() }));
```

The table above is illustrative: field names with no schema (`label`, `HostPattern`, …) are elided. Enums I did not
check in source are marked.

Two kinds of SDK knobs stay out of the schema: the ones hare **sets itself** and the ones it **withholds** (brief:
tenancy, security, billing). They are:

- `getAIBinding`, the gateway id, provider keys, and any `LanguageModel` object. Models are strings from the platform
  catalog only.
- `hydrationByteBudget`, `chatRecovery`, and `hookTimeout`. These are platform-tuned.
- `extensionLoader`, `HostBridgeLoopback`, the compat date and flags, routes, and DO classes.
- Raw `env` and unrestricted egress.

## 4. Extension tier (Dynamic Workers)

The extension shape is Think's: `{ tools: { name: { description, parameters, required, execute } }, hooks: { beforeTurn, … } }`.
The manifest sets permissions: `network` hosts, `workspace`, `context.read/write`, `messages`, `session.sendMessage`
(agents-src: `packages/think/src/extensions/types.ts:57-106`). Tools are namespaced `<ext>_<tool>`.
`beforeTurn` folds serializable `TurnConfig`. The other hooks only observe (agents-src:
`design/think-extensions.md`, "Extensions Think loads from source").

### Build on save, in a Worker

Use `@cloudflare/worker-bundler` inside `hare-web`'s build endpoint, or a small `hare-build` Worker.

- It only runs in workerd. It uses `esbuild-wasm`, and it fetches packages from the npm registry at runtime
  (agents-src: `packages/worker-bundler/README.md`, `src/installer.ts:22`).
- It is marked experimental. Fallback: run esbuild in a GitHub Action or a Container, behind the same API.

Steps:

1. Input: `index.ts`, which default-exports `{ tools, hooks }`, plus a `package.json` dependency list checked
   against a denylist and size budget.
2. Bundle to a single IIFE: `var __hareExt = (() => { …; return mod.default; })()`. Then emit the source expression
   `(() => { <iife>; return __hareExt; })()` so it fits Think's `const __ext = (${source})` wrapper.
   Reject `cloudflare:*` imports.
3. Budgets: about 1 MB of source after minify **[budget to tune]**, a build timeout, and the
   `@hare/extension-types` typings for authoring.
4. Store `ext/{sha256}.js` plus the manifest in R2, and record the digest on the new `agent_version`.

### Load

- `getExtensions()` returns `[{ manifest, source }]`, read from R2 by digest and cached in DO memory.
- `extensionLoader = new LimitedLoader(env.LOADER, plan)`. This is a wrapper object with the `WorkerLoader` shape:
  - `get(name, cb)` calls the real `get(`${name}-${plan.tier}`, async () => ({ ...(await cb()), limits: { cpuMs, subRequests }, tails: [ctx.exports.HareExtTail({props:{tenant, agent}})] }))`.
  - That puts the CPU and subrequest caps and per-tenant log capture back without forking Think.
  - **[unverified at runtime; types allow it]**. If it fails, upstream a `limits` option to `ExtensionManager`.
- Network:
  - Re-export `HostBridgeLoopback` from `hare-agents`, so `permissions.network` hosts are enforced (agents-src:
    `packages/think/src/extensions/manager.ts:250-277`). Private IPs and TCP are refused.
  - An empty list means no network at all.
  - Hare also caps the list at 10 hosts and blocks its own domains and Cloudflare API hosts.

### Capability surface

The capabilities passed in are exactly Think's `host` API, gated by manifest permissions:

- `readFile`/`writeFile`/`listFiles` on the agent workspace;
- `getContext`/`setContext` on its own blocks;
- `getMessages(limit)` when `messages: "read"`;
- `sendMessage` when allowed;
- `getSessionInfo`.

(agents-src: `packages/think/src/extensions/host-bridge.ts:174-248`.)

No AI binding, D1, R2, or secrets are passed. When an extension needs a model call, hare adds a metered `host.ai`
binding later, through a `ctx.exports` loopback with props `{tenant, agent}`, so it goes through the gateway and the
ledger.

### Limits

| Limit | Value |
| --- | --- |
| Extensions per agent | 1 user extension plus hare built-ins. This bounds DW count, and the 10-in-flight-per-DO limit matters because each extension is its own DW |
| Tool `execute` CPU | `cpuMs` from the plan, e.g. 50 ms free / 500 ms paid **[to tune]** |
| Subrequests | e.g. 20 |
| Hooks | `hookTimeout` 5 s |

DW billing is the per-day unique id+code charge. The DW count is metered into the ledger as a non-token line
(§8).

Deferred: facets (extension-owned SQLite), `onEvent → intent` handlers in the Pigeon style for task agents, and the
LLM-driven `load_extension` tool. That tool stays off, since tenants' models must not mint code.

## 5. BYO-agent tier: `hare-connect`

The user's agent runs on their Cloudflare account. Hare provides identity, the agent directory, push, and the apps.

- **Chat traffic goes app ↔ user Worker directly.** Hare does not proxy it, so hare pays no egress and adds no latency.
- **Hare is the auth issuer.** Its JWKS is at `https://hare…/.well-known/jwks.json`, with EdDSA keys.

The package is about 300 lines with zero hare-side state. It depends on `jose`, and on `agents` only as a peer:

```ts
import { createHare } from "hare-connect";
const hare = createHare({ agentId: env.HARE_AGENT_ID, key: env.HARE_AGENT_KEY /* Ed25519 private JWK */ });

// 1. Token verification, plugged into the SDK's routing hooks
routeAgentRequest(req, env, {
  onBeforeConnect: hare.authorize({ route: (c) => ({ className: "MyAgent", name: `u-${c.sub}` }) }),
  onBeforeRequest: hare.authorize({ route: (c) => ({ className: "MyAgent", name: `u-${c.sub}` }) }),
});
// 2. Push API
await hare.push({ userId, title, body, threadUrl, tag });   // POST hare /v1/push, private_key_jwt auth
// 3. Agent card (served by the user's Worker)
export const card = hare.card({ name, description, chatPath: "/agents/my-agent/{instance}", voice: false });
```

### Token verification

- Pull the token from `?hare_token=`, since WebSocket upgrades cannot carry headers cross-origin (agents-src:
  `docs/agents/cross-domain-authentication.md:5-27`).
- Verify it against the cached JWKS with `aud = agentId`, `iss = hare`, and `exp ≤ 5 min`.
- Then require the router-resolved `{className, name}` to equal `route(claims)`.

### Push

- The request carries `{ userId, title, body, url?, tag?, threadId? }`, and the user's agent signs an assertion with
  its registered Ed25519 key.
- Hare checks that `userId` has authorized this agent, rate-limits per agent, and fans out to the user's devices
  (APNs, web push).

### Registration

1. `npx hare-connect register --url https://my-agent.example.workers.dev`
2. The CLI opens browser auth, then creates `byo_agents` and the agent row.
3. Hare issues `HARE_AGENT_ID` and stores the agent's public key.
4. Ownership is proven ACME-style: the CLI writes a nonce that hare fetches from `/.well-known/hare-agent.json`.

### Protocol requirements for a BYO agent

| Requirement | Details |
| --- | --- |
| Chat wire protocol | Speak the Agents SDK chat WebSocket protocol, as Think and AIChatAgent do: `cf_agent_use_chat_request`/`_response`, `cf_agent_chat_messages`, stream resume, tool results and approvals, cancel. Hare protocol v1 pins those message types, at the SDK versions hare tests against |
| Message format | AI SDK `UIMessage` parts plus hare data parts (§6) |
| Auth | Accept `hare_token` |
| Agent card | Serve `/.well-known/hare-agent.json` with `{ protocol: ["hare/1"], name, chatPath, capabilities, a2a? }` |
| Optional | `@callable` RPC surfaced in the app as actions; an MCP endpoint for the directory |

Hare publishes a conformance test (`npx hare-connect check <url>`).

## 6. Client protocol and message spec

The protocol is `hare/1`. Its transport is the Agents SDK chat WebSocket. Its payload is AI SDK v7 `UIMessage`. Hare
owns the following.

### Data part catalog (`@hare/protocol`)

These parts use `dataPartSchemas` (AI SDK `UIDataTypesToSchemas`). Each hare part has `v` (part version) and a required
`fallbackText`:

| Part | Purpose |
| --- | --- |
| `data-hare-notice` | Cap reached, fallback model in use, extension error |
| `data-hare-event` | An inbound event shown in the thread. Replaces Tern's metadata-only event marker |
| `data-hare-ui` | `{ catalog: "hare-ui@1", spec, fallbackText }`, a json-render spec |
| `data-hare-attachment-ref` | R2 or workspace file reference |
| `data-hare-cost` | Per-turn cost, optional, as Tern's turn spend shows |

### Message metadata schema

`{ hare: { turnId, channel: "web"|"voice"|"event"|"schedule", model, fallback?: boolean } }`.

### Versioning

- Clients send `hare_protocol=1` alongside the token. The agent card lists the versions it supports.
- Additive changes, such as new parts or new optional fields, do not bump the version. Removals or semantic changes
  do, and agents serve N and N-1.

### Unknown-part fallback (mandatory in every client)

| Part type | Render as |
| --- | --- |
| Unknown `data-*` | Its `fallbackText` if present, else hidden |
| Unknown `tool-*` / `dynamic-tool` | Generic collapsible tool row by `state` (input-streaming / input-available / output-available / output-error / approval-requested) |
| Unknown part type | A small "unsupported content" chip |
| `reasoning` | Collapsed |
| `file` | By media type |

### Web client

- `useAgentChat` from `@cloudflare/ai-chat/react`, or Think's react export.
- Rendered with AI Elements (`Conversation`, `Message`, `Response`/Streamdown, `Tool`, `Reasoning`), as Tern does.
- `data-hare-ui` renders through json-render React with a shadcn component map.

### SwiftUI client

- A Swift `HareProtocol` package: WebSocket client, chunk reducer → `[UIMessage]`, and resume via
  `cf_agent_stream_resume_request`.
- Plain parts render with native SwiftUI views (Text/AttributedString markdown, `DisclosureGroup` for tools).
- `data-hare-ui` renders through json-render's SwiftUI package **[unverified: brief says ≥0.23]**, mapped to native
  controls.
- Golden-fixture tests run the same recorded chunk streams through the web and Swift reducers.

### Where json-render fits

json-render is used only for agent-generated UI. A built-in tool, `render_ui`, takes a spec, validates it against
the published `hare-ui` catalog (zod), and writes a `data-hare-ui` part. The catalog is versioned and published, so
BYO agents can emit it too.

## 7. Auth

- **Better Auth** on `hare-web`:
  - D1 through the Drizzle adapter (hare already uses Better Auth and Drizzle).
  - GitHub social provider; cookie sessions for the web app.
  - The organization plugin is deferred. Tenant = user in v1, as an open question.
- **Native app:**
  - Hare acts as an OAuth 2.1 authorization server: authorization code + PKCE, using Better Auth's OAuth provider/OIDC
    plugin **[unverified: exact plugin name in 1.4]**.
  - The iOS app uses `ASWebAuthenticationSession` → `/oauth/authorize` (GitHub sign-in inside) → code → token. The
    refresh token goes in the Keychain.
  - The same server later authorizes third-party MCP clients for the MCP host. The device-code flow is for CarPlay or
    TV if ever needed.
- **Connecting to a specific agent DO:**
  1. The client calls `POST /v1/connect-token { agentId, principal? }` with its session.
  2. `hare-web` checks the registry ACL: owner, or (later) an invited member.
  3. It mints a JWT (EdDSA, 5 min) with:
     - `sub` user, `tid` tenant, `aid` agent, `cls` className, `do` instance name, `scope` `["chat","voice"]`,
       `pv` protocol;
     - for BYO agents, `aud` = the agentId registered for that URL.
  4. `hare-agents` verifies it in `onBeforeConnect`/`onBeforeRequest` and compares it to the resolved
     `{className, name}` (agents-src: `docs/agents/routing.md:690-724`).
  5. On reconnect the client fetches a new token (JWT refresh pattern, `cross-domain-authentication.md:80-100`).
  6. Viewers get readonly connections through `shouldConnectionBeReadonly` (`docs/agents/readonly-connections.md`).
- **Event intake:** a per-agent HMAC secret from the vault, verified at the edge before the DO RPC (tern:
  `server.ts:56-76`, `agent/events.ts`).
- **Credential vault** (MCP header secrets, webhook secrets, messenger tokens):
  - Values are encrypted with a platform KEK (Secrets Store binding **[unverified for per-tenant runtime writes]**,
    else AES-GCM with a Worker secret key) and stored in the agent's DO SQLite.
  - The definition holds only `{ vault: name }` refs, and values are written through a dedicated API. Logged text is
    redacted, as Tern's `redact` does.
  - MCP OAuth tokens already live per DO, through `addMcpServer` (tern: `agent/tern.ts` `addServer`).

## 8. Metering and billing

### Ledger authority

`HareLedger` is one DO per tenant: single writer, strongly consistent. Tern's per-DO ledger (tern: `agent/spend.ts`)
stays inside each conversation DO as the detailed per-turn record (turn id, model, tokens, estimated cost, status).
The tenant DO holds money.

```
ledger_entries(id, kind: grant|purchase|hold|release|charge|refund|adjust, micro_usd INTEGER,
               ref TEXT /* turnId | callId | stripe id */, agent_id, meter, qty, meta JSON, at)
balance = Σ micro_usd (materialized in a single row, updated in the same transaction)
```

### Turn flow

1. **`beforeTurn` reserve.** `ledger.reserve(turnId, est)`.
   - `est` = maxSteps × (input estimate + maxOutputTokens) × price × markup, clamped to `perTurnMaxUsd`.
   - If balance − holds < est, the turn is refused with a `data-hare-notice`.
   - For event turns, `eventsOverCap: "fallback"` retries the reservation on the fallback model, else the event is
     dropped and recorded.
2. **`onStepEnd` charge.** `ledger.charge(turnId, stepCost × markup)`, using Tern's `usageOf`/`stepCost` with the
   platform price table.
3. **`onChatResponse` settle.** Releases the rest of the hold. A turn that exceeds its hold mid-turn is aborted at the
   next step: `beforeStep` checks `ledger.remaining(turnId)`.
4. **Nightly reconcile.** AI Gateway analytics are grouped by `metadataValue(key:"tenant")` (CF:
   `ai-gateway/features/spend-limits` "Monitoring spend"). Drift goes to `adjust` entries and an alert. The gateway
   cost is the truth for provider spend.

### Prepaid credits and markup

- v1: grants by admin (invite cohort). A credit purchase is a Stripe Checkout later, into `purchase` entries.
- Markup is per plan, e.g. 1.25× on provider cost **[Andrew to decide]**.
- A free tier, if any: a `FreePool` DO with a global daily budget. Tenants without a card on file draw from it, with
  a per-tenant daily slice.

### Hard caps (layered)

1. Ledger balance and holds.
2. Per-agent `dailyCapUsd` (Tern's day logic: user timezone, push once when the cap is crossed).
3. AI Gateway Policy: per-`tenant` daily budget (split by value) plus a global daily budget, returning 429. Think
   retries 429s (`docs/think/index.md:967+`), so `classifyChatError` must map a gateway budget 429 to `"fatal"`.
4. The kill switch `agents.status = suspended` is checked in `authorize` and `beforeTurn`.

### Runaway protection

| Protection | Value |
| --- | --- |
| `maxSteps` | Clamped |
| `chatStreamStallTimeoutMs` | On (120 s) |
| Tool-call budget per turn | `beforeToolCall` |
| Schedules | Minimum 5-minute interval, maximum 10 per agent |
| Event intake | Rate limit per agent (Workers rate-limiting binding) plus idempotency keys (Tern `event_key`) |
| Extension | `cpuMs`/`subRequests` |
| Consecutive failed turns | After N, the agent auto-pauses and the owner gets a push |

### Non-token meters

These are recorded as `charge` entries with `meter` and `qty`:

| Meter | Source | Version |
| --- | --- | --- |
| `voice_sec` | `onCallStart`/`onCallEnd` wall time; STT/TTS priced per minute | v1 with voice |
| `dw_day` | One per unique extension id+code per day, from the loader wrapper | With extensions |
| `ext_cpu_ms` | Extension tail events **[unverified: CPU field in tail events for DWs]** | With extensions |
| `browser_sec`, `sandbox_sec` | When those tools exist | Later |
| DO duration and storage | Covered by a flat platform fee, not metered | v1 |

## 9. Upgrades

- **Pin exact versions** (no `^`) of `agents`, `@cloudflare/think`, `@cloudflare/voice`, and `ai` in the Bun catalog.
  Every DO runs the same code, so per-agent SDK pinning is impossible inside one Worker.
  - Per-cohort pinning would need separate "ring" Workers with separate DO namespaces, which means data migration to
    move an agent between rings. Not v1.
- **Upgrade pipeline:**
  1. A Renovate PR for the pinned bump.
  2. Read the release's "Upgrading from" notes (e.g. `docs/think/index.md:967-1010`).
  3. In staging, run a recorded-conversation replay fleet using `packages/fake-model`. This covers stored-format
     fixtures from every prior release.
  4. In prod: `wrangler versions upload`, then a gradual deploy at 5% → 25% → 100%, with
     `--durable-objects-code-update-mode deferred 300s`. Each DO is pinned to its assigned version and resets once
     (CF: gradual deployments with DOs).
- **Forward-only.** Once a DO has woken on the new Think, it cannot roll back. The rollback plan is fix-forward.
  - DO class lifecycle changes, such as adding `HareTask`, ship in their own deploy, since they are atomic and
    unrollbackable.
- **Hare-owned storage migrations:**
  - A `hare_meta(schema_version)` table in each DO.
  - Ordered, idempotent migration functions run in `onStart` before serving. Tern's lazy
    `CREATE TABLE IF NOT EXISTS` is replaced with numbered steps.
  - After 100% rollout, a "touch sweeper" (Workflow or Queue, 50 concurrent) walks `conversations` in D1 and calls
    `ping()` on each DO. Think's and hare's migrations then happen off the user path. The sweeper records
    `sdk_version`/`storage_version` back to D1, so stragglers are visible.
- **Definition schema migrations** are separate. They run on read (`v1→v2`), and an agent version is re-saved only
  when its owner edits it.

## 10. Observability per tenant

Everything carries `tenant` and `agent`. DO names embed `agentId`, and the registry maps agent → tenant.

| Signal | Where | Tenant-facing? |
| --- | --- | --- |
| Turn ledger: tokens, cost, model, status, fallback | DO SQLite (Tern `spend.ts`) plus `HareLedger` | Yes, on the Usage screen |
| Agent activity: turns, errors, tool calls, MCP connect state, event receipts | Tail Worker (`hare-tail`) consuming `diagnosticsChannelEvents` and logs (agents-src: `docs/agents/observability.md:80-100`) → Analytics Engine with index = `tenantId` | Yes, an "Activity" tab built from AE SQL |
| Model requests | AI Gateway logs filtered by metadata `tenant`. Payload logging off by default (`cf-aig-collect-log-payload: false`) | Admin only |
| Traces | Think OTLP tracing with identity `agentId`/`conversationId` (`observability.md:547-560`) → an OTel backend | Admin, opt-in |
| Extension logs | `tails` injected by the loader wrapper → `HareExtTail` → AE + recent buffer | Yes, under extension "Logs" |
| Fleet health | D1 `sdk_version`/`storage_version`, DO deployments tab | Admin |

## 11. Web app (lean v1)

The stack is TanStack Start on `hare-web` (Router, Query, Form, Table), shadcn, and AI Elements. Screens:

1. **Sign in** with GitHub.
2. **Agents list.** Hosted and connected (BYO) agents, with status, last activity, and today's spend. "New agent"
   offers a template picker (one template in v1) or "Connect your own".
3. **Agent → Chat.** AI Elements over `useAgentChat`, with `hare_token` connect; history pager (Tern `getHistoryPage`);
   per-turn cost.
4. **Agent → Config.**
   - A form generated from `AgentDefinition`'s JSON Schema with TanStack Form. Groups follow the schema sections.
   - Locked template paths are read-only.
   - Shows the diff against the active version (still open). Publish creates a version; version history lists
     earlier ones, and restoring one saves a copy as the new active version.
   - Also covers memory and context-block editors and MCP servers with OAuth status (Tern's settings screen,
     generalized).
5. **Agent → Usage.** Turn table (TanStack Table), daily chart, cap setting.
6. **Account → Credits.** Balance, ledger entries, grants. Stripe comes later.
7. **Connect your own** (BYO). Registration status, key rotation, conformance check result.
8. **Admin** (role-gated). Tenants, grants, suspend switch, fleet versions.

Out of v1: the visual builder, analytics, teams, embeds, and the marketplace.

## 12. Build order

This follows the brief's sequencing: the app layer for user-owned agents first, then hosted templates, then the
builder.

| Phase | Ships | Exit criterion |
| --- | --- | --- |
| **P0 Foundations** | Two Workers. D1 schema. Better Auth with GitHub. JWKS and `/v1/connect-token`. `@hare/protocol` (data parts + fixtures). `@hare/agent-schema` v1. AI Gateway `hare-staging`/`hare-prod` | Signed-in user gets a token that `hare-agents` verifies against a resolved `{className, name}` |
| **M1: smallest useful** | (a) `hare-connect` (verify, push, card, register CLI) and the agent directory. (b) `HareChat` = Tern core generalized: one template ("personal assistant"), definition-driven config, `getGateway` tenant metadata. (c) Web: list, chat, config form, usage. (d) `HareLedger` with admin grants, reserve/charge/settle, per-agent cap, gateway Policy backstop, kill switch. (e) Web push | Andrew uses a BYO agent and a hosted agent from the same web app. Every hosted turn is debited, and a zero balance blocks the next turn |
| **M2: native** | SwiftUI app (`HareProtocol` Swift package, OAuth PKCE, directory, chat, APNs push, widgets). Voice on `HareChat` + `voice_sec` meter. Protocol conformance tests shared with web | Same thread from phone, web, and voice. Pushes arrive on iOS |
| **M3: events and reach** | `HareTask` host. Signed webhook intake. Schedules from the definition. MCP exposure via `createMcpHandler`. Credential vault. First messenger channel | A webhook wakes a task agent that pushes a result, metered |
| **M4: extensions** | Bundler endpoint, extension editor, R2 by digest, `LimitedLoader` (limits + tails), extension logs, `dw_day` meter | A user's TS file with one npm dependency adds a tool, sandboxed with network allowlist and CPU cap |
| **M5: commerce and builder** | Stripe credits, optional free pool, more templates, A2A cards, no-code builder, Pi harness evaluation, eject (export definition + extension + template repo) | — |

## Open questions for Andrew

1. **Tenancy.** Is tenant = user enough for v1, or do orgs and teams need to exist on day one (Better Auth
   organization plugin)?
2. **Conversation model.** One endless thread per (agent, user), as Tern does, or multi-thread from the start (Think
   directory and facets pattern, more work)?
3. **Shared agents.** Can an owner let other people chat with their agent? If so, who pays: the owner's ledger, or
   per-user?
4. **BYO pricing.** BYO agents use no hare-metered model calls. Is BYO free, a subscription, or per-device or
   per-push?
5. **Model supply and markup.** Platform keys via AI Gateway Unified Billing, or platform-owned BYOK keys stored in the
   gateway? Which markup? Is Workers AI only at launch, or frontier models too?
6. **Two Workers.** OK to split `hare-web` and `hare-agents`? The reason is that UI deploys would otherwise reset
   every live agent DO.
7. **MCP host.** `McpAgent` is deprecated. OK to replace the "MCP server agent" class with `createMcpHandler` in front
   of the tenant DO?
8. **Extension format.** Accept Think's `{tools, hooks}` shape as the public contract, which is closest to stock, or
   define a hare module format compiled down to it, which is stable if Think changes?
9. **APNs.** Sign and send directly from Workers (needs HTTP/2 to APNs, **[unverified]**), or through a small relay?
   This also needs the Apple key setup.
10. **Free tier.** Now or after Stripe? If now: the daily pool size, and whether card-on-file gating waits for Stripe.
11. **Privacy defaults.** AI Gateway payload logging off for all tenants, and transcript retention limits?
12. **Domains.** The hostnames for web, agents, and the JWKS issuer. Tokens embed the issuer, so pick before M1.
