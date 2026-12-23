# 413e: Sub-agent OAuth MCP servers (reuse parent member tokens)

Design for the first follow-up in [#413](https://github.com/andrew-bierman/hare/issues/413), task
`hare-3qo`. Design and phased plan only; no runtime code changes in this PR.

- **Status:** proposed
- **Depends on:** A13 sub-agents (#411), A12 MCP OAuth (#442, #451)
- **Touches:** `apps/hare-agents/src/hare-chat.ts`, a small shared descriptor type, tests; optional
  Phase 2 touches `apps/hare-web/src/components/mcp-connections.tsx` and parent callables.
- **Does not touch:** `apps/hare-agents/src/authorize.ts`, `apps/hare-agents/src/mcp.ts`,
  `docs/revamp/06-sdk-parity.md` `## Summary`, or the other #413 slices.

## Problem

A sub-agent runs as a facet of the parent's `HareChat` Durable Object. The facet has its own SQLite
storage and loads the child agent's definition, including `mcp.servers`, through the trusted
`hare_sub_agent` identity row:

- `HareChat.#beforeTurnInner` reconciles MCP servers and waits for connections for every instance,
  facets included (`apps/hare-agents/src/hare-chat.ts:2096-2098`).
- `#syncMcp` adds servers with `addMcpServer(name, url, { id: name, callbackHost:
  this.env.HARE_WEB_ORIGIN })` (`hare-chat.ts:1213-1239`).
- `#turnTools` merges `this.mcp.getAITools()` and builds approval metadata from
  `this.mcp.listTools()`, again for every instance (`hare-chat.ts:1302-1398`).

Non-OAuth servers can connect without a callback. OAuth servers cannot:

1. **The callback URL cannot reach the facet.** With `callbackHost` and no `callbackPath`,
   `agents@0.37.1` builds `${callbackHost}/agents/${prefix}/${camelCaseToKebabCase(class)}/${host.agentName()}/callback`
   (`agents/dist/src-vVpvjPo4.js:1787-1797`). On a facet, `host.agentName()` returns the facet's
   logical name, not the nested `/sub/...` route (`src-vVpvjPo4.js:4055-4057`). The redirected URL
   therefore names a top-level-looking instance that does not exist, and never reaches the facet.
2. **`isOAuthCallback` only accepts the top-level route shape.** It matches
   `/agents/${cls}/${encodeURIComponent(route.name)}/callback` with a single-segment instance name
   (`apps/hare-agents/src/authorize.ts:32-38`). A nested facet callback path has no connect token
   and would be rejected with 403.
3. **Nothing surfaces a facet sign-in link.** `getMcpStatus`/`connectMcpServer` are `@callable()` on
   the parent/top-level instance and report only the *parent's* definition servers
   (`hare-chat.ts:2495-2520`). `McpConnectionsNotice` (`apps/hare-web/src/components/chat.tsx:227`)
   and the MCP tab (`apps/hare-web/src/components/agent-settings.tsx:1187`) query that top-level
   instance only. The facet has no route the browser talks to.
4. **Facets have no independent alarms.** The parent owns the physical alarm; a facet-only sign-in
   completion has no scheduled retry path of its own.

Result: for a child agent whose `mcp.servers` needs OAuth, the server stays `authenticating` (or
fails) inside the facet, its tools never enter the child's turn tool set, and a delegated task runs
without them.

## Constraints

- **Reuse the SDK's MCP and OAuth machinery.** No custom authorization-code exchange, PKCE, token
  storage, or refresh code. Any hand-rolled OAuth/token storage is a review block.
- **Never move credentials.** Tokens stay in the owning DO's storage; only tool descriptors and
  tool results cross an internal boundary. Sign-in URLs never appear in transcripts, model
  messages, logs, telemetry, or `getMcpConnections` results (`apps/hare-agents/src/mcp.ts`).
- **Use persisted identity only.** A facet's target sub-agent id, user id, and org id come from its
  `hare_sub_agent` row written from the parent's trusted envelope (`hare-chat.ts:435-487`,
  `1467-1474`), never from model input.
- **Keep depth 1.** Facets do not expose sub-agent tools (`hare-chat.ts:1424`).
- **Installed versions:** `agents@0.37.1`, `@cloudflare/think@0.26.0`,
  `@modelcontextprotocol/client@2.6.0`, `zod@4.6.7` (has `zod.fromJSONSchema`). Think's
  `docs/multi-chat.md:394-470` documents a `SharedMCPClient` and descriptor/call RPC pattern, but
  `SharedMCPClient` is **not exported by the installed `agents@0.37.1`**; only its contract is
  documented. We reproduce the contract locally (about 40 lines) and swap to the SDK helper when
  it ships.

## Options

### A. Facet owns its connections; route nested callbacks to it

Give the facet its own successful OAuth callback: pass an explicit `callbackPath` that includes the
facet's route, extend `authorize.isOAuthCallback` to accept nested facet paths, route the callback
through `hare-web` to the facet, and surface the facet's `authUrl` in the parent thread.

Rejected as the primary design:

- Every facet would need its own sign-in and token copy, separate from the member's top-level
  child-agent instance, and the sign-in would still not complete while no parent/thread is alive.
- It widens the unauthenticated callback route in `authorize.ts` to nested paths and adds a
  browser-visible mapping from parent thread to facet name.
- It duplicates OAuth state per facet lifetime even though facets already have base persistence but
  no own alarm.

### B. Parent owns the MCP registry; child proxies the parent's servers

The parent's existing `this.mcp` owns connections and tokens; the facet proxies the parent's
descriptors and calls over DO-RPC through `parentAgent(HareChat)`. This mirrors the Think
multi-chat example literally, using the parent as the "directory".

Viable, but it serves the *parent's* `mcp.servers` to the child. A child that declares its own MCP
servers still cannot use them unless they are also added to the parent, which couples two agents'
definitions and member tokens. It also raises the question of whether MCP tools should be inherited
by every sub-agent regardless of the child definition. That is a separate product decision.

### C. Recommended — the sub-agent's own member instance owns its servers; the facet proxies them

A sub-agent is also an ordinary agent with its own top-level member instance named
`${agentId}.${userId}`. That instance already has a working OAuth callback route
(`/agents/hare-chat/{agentId}.{userId}/callback` matches `isOAuthCallback`), existing browser
`getMcpStatus`/`connectMcpServer` callables, the MCP tab and chat notice, and SDK-managed token
storage.

The facet does not keep its own MCP connections. It resolves its own top-level member instance
from its trusted identity row and calls two top-level, non-`@callable` DO-RPC methods:

- `listMcpToolDescriptors(...)` — reconcile/wait and return serializable tool descriptors.
- `callMcpTool(serverId, name, args)` — execute one tool call through that instance's
  `this.mcp.callTool(...)`.

This is the same RPC shape as the SDK's multi-chat "share MCP servers" pattern, with the child
agent's own top-level instance as the directory instead of the parent. It gives the child the
tools for **its own definition's** servers, using the member's existing tokens, without changing
OAuth, the callback route, or token storage, and with the sign-in surfaces that already exist.

## Design (Option C)

### Resolution and ownership

- Facet identity comes from `#readSubAgentIdentity()` (`hare-chat.ts:435-444`), persisted by
  `startAgentToolRun` from the parent's `SubAgentInput` envelope (`hare-chat.ts:470-487`). The
  envelope's `subAgentId`, `parentAgentId`, `userId`, `orgId` are bound by the parent's
  `#subAgentTools` (`hare-chat.ts:1467-1474`), never by the model.
- The top-level child instance name is `${sub.subAgentId}.${sub.userId}`, matching the top-level
  parser in `#identity()` (`hare-chat.ts:460-466`) and `connectInstanceName` used by
  `readMcpConnections` (`apps/hare-agents/src/mcp.ts`). The facet resolves it through
  `this.env.HareChat` with the SDK's `getAgentByName` (exported by `agents`; the binding is
  declared in `apps/hare-agents/wrangler.jsonc`).
- The facet already verifies the child definition's organization against `sub.orgId`
  (`hare-chat.ts:527-528`), and the top-level instance loads the same agent row. The RPC methods
  accept an optional `expectedOrgId` and compare it with the loaded row for defense in depth.
- We deliberately do **not** use `parentAgent()` here. The parent's identity and MCP servers are
  unrelated to the child's own declared servers; resolving the child's own top-level instance keeps
  the two agents independent.
- Top-level instances keep the current code path unchanged: their own `this.mcp` is the source of
  tools and sign-in state.

### DO-RPC contract

Add a serializable descriptor type, for example in
`packages/definition/src/mcp-status.ts` or a small `apps/hare-agents/src/subagent-mcp.ts` module:

```ts
export interface McpToolDescriptor {
	serverId: string
	name: string
	title?: string
	description?: string
	inputSchema?: Record<string, unknown>
	outputSchema?: Record<string, unknown>
	annotations?: McpToolAnnotations & { title?: string }
}
```

The fields mirror one entry of `MCPClientManager.listTools()` (`Tool & { serverId }`), which is
plain JSON Schema and structured-clone safe; `McpToolAnnotations` is the existing type in
`@hare/definition` (`packages/definition/src/approval.ts`). `CallToolResult` below is the MCP
SDK's `callTool` result (`content`, `isError`).

Add two methods to `HareChat`. Neither is `@callable()`; they are reachable only over Durable
Object RPC and are rejected when invoked on a facet (to prevent recursion):

```ts
// Top-level only.
async listMcpToolDescriptors(
	timeoutMs = 5_000,
	expectedOrgId?: string,
): Promise<McpToolDescriptor[]> {
	if (this.#readSubAgentIdentity()) throw new Error('MCP servers are served by the top-level instance')
	const { def, row } = await this.#load()
	if (expectedOrgId && row.organizationId !== expectedOrgId) throw new Error('...')
	await this.#reconcileMcp(def)
	if (timeoutMs > 0 && def.mcp.servers.length > 0) {
		await this.mcp.waitForConnections({ timeout: timeoutMs })
	}
	const allowed = new Set(
		def.mcp.servers
			.filter((s) => !this.#mcpProblem(s.url))
			.map((s) => s.name),
	)
	return (this.mcp.listTools() as McpToolDescriptor[]).filter((t) => allowed.has(t.serverId))
}

// Top-level only. Not @callable(): a browser must not bypass the facet's approval
// decisions, and only declared, connected servers are callable.
async callMcpTool(
	serverId: string,
	name: string,
	args: Record<string, unknown>,
): Promise<CallToolResult> {
	if (this.#readSubAgentIdentity()) throw new Error('MCP servers are served by the top-level instance')
	const { def } = await this.#load()
	const declared = def.mcp.servers.find((s) => s.name === serverId)
	if (!declared || this.#mcpProblem(declared.url)) throw new Error(`Unknown MCP server ${serverId}`)
	if (declared.approval === 'never') throw new Error(`MCP server ${serverId} is disabled`)
	if (!this.getMcpServers().servers[serverId]) throw new Error(`MCP server ${serverId} is not connected`)
	return this.mcp.callTool({ serverId, name, arguments: args })
}
```

Notes:

- Reconcile and wait reuse the existing `#reconcileMcp` serialization (`#mcpSync`) and the SDK
  `MCPClientManager`, so no new connection or token code is introduced. `timeoutMs` should be
  clamped to the schema's `0..15_000` range.
- `callMcpTool` validates `serverId` against the loaded definition, URL policy (`#mcpProblem`,
  `hare-chat.ts:1179-1182`), the server's `approval !== 'never'`, and live connection presence
  before delegating to `this.mcp.callTool(...)`. Any SDK `MCPAuthorizationRequiredError` propagates
  as a tool error when a step-up re-auth is needed; the connection moves to `authenticating` in the
  top-level instance and the UI can surface the new link.
- The multi-chat doc's rationale for keeping `callMcpTool` non-`@callable` applies: the browser
  cannot invoke it directly to bypass the facet's tool set or approval decisions. If Hare later
  adds `beforeToolCall`/`afterToolCall` hooks, run them here as the shared hook point.

### Facet integration

Keep the parent path untouched; branch only when `#readSubAgentIdentity()` is present.

1. **Before the turn (`#beforeTurnInner`).** For a facet, skip `#reconcileMcp(def)` and the facet's
   own `mcp.waitForConnections(...)` (`hare-chat.ts:2096-2098`). The child's top-level instance
   reconciles its own definition inside `listMcpToolDescriptors`, which the facet calls while
   building its tools. (The methods on the facet's own `this.mcp` then never add servers or hold
   tokens.)
2. **Tool source (`#turnTools`).** The existing method is synchronous and reads
   `this.mcp.getAITools()` / `this.mcp.listTools()` (`hare-chat.ts:1309-1318`). Prepare the MCP
   source before calling it, or make the fetch asynchronous:
   - Top-level: current `this.mcp` path.
   - Facet: resolve the top-level child stub, call
     `stub.listMcpToolDescriptors(def.mcp.connectTimeoutMs, sub.orgId)`, and convert the returned
     descriptors into an AI SDK `ToolSet` with:
     - key `tool_${serverId.replace(/-/g, '')}_${name}` — the same key format as the SDK's
       `MCPAIToolConverter` (`agents/dist/client-Bn3DrUe4.js:1346`) and the existing `mcpMeta`
       (`hare-chat.ts:1312`); `approvalFor` matches both dashed and stripped names;
     - `inputSchema: descriptor.inputSchema ? z.fromJSONSchema(descriptor.inputSchema) :
       z.fromJSONSchema({ type: 'object' })` (and optional `outputSchema`), skipping tools whose
       schema fails conversion with a warning, as the SDK does (`client-Bn3DrUe4.js:1331-1341`);
     - `title: descriptor.title ?? descriptor.annotations?.title`, `description`, and `execute`
       that calls `stub.callMcpTool(serverId, name, args)`, turns `result.isError` into a thrown
       error with the first text content (matching SDK converter `client-Bn3DrUe4.js:1352-1364`),
       and otherwise returns the result.
   - Build `mcpMeta` from the same descriptors (`serverId`, `annotations`) so `approvalOf`,
     `catalog`, `direct`, the removed-server `tool_` filter (`hare-chat.ts:1351`), result cap, and
     secret redaction (`hare-chat.ts:1380-1385`) all work unchanged.
3. **Status callables defensively.** If `getMcpStatus`/`connectMcpServer` is somehow called on a
   facet, delegate to the top-level child instance instead of reading or mutating facet-local MCP
   state. Browser paths still use the top-level instance; this only keeps facets from creating
   orphan state.
4. **`onStart`.** Leave `configureOAuthCallback` in place (`hare-chat.ts:1143-1156`); a facet never
   adds MCP servers, so it never receives a callback. The top-level child instance already runs the
   same handler.

### Approval and exposure

- Approval is resolved on the facet from the child definition's `mcp.servers[].approval` via
  `approvalFor` (`packages/definition/src/approval.ts`), using annotations returned in the
  descriptors just as the parent path does today. `never` drops tools, `ask` sets
  `needsApproval: true`, `auto` uses MCP annotations (read-only hint / non-destructive).
- Tool search/catalog behavior is unchanged because tool keys retain the SDK naming convention.
- `callMcpTool`'s `serverId` allowlist and `approval !== 'never'` check are defense in depth;
  `never` tools are already absent from descriptors and from the facet's `#turnTools`.
- Removing a server from the child definition removes it from `listMcpToolDescriptors` (filtered by
  `def.mcp.servers`) and lets the top-level instance's next `#reconcileMcp` remove the stored token
  and connection through `removeMcpServer` (`hare-chat.ts:1219-1221`).

### Sign-in surfacing

**Phase 1 (minimum):** the member signs in to the child agent's servers from the child agent's own
member instance — its chat MCP notice or its agent-settings MCP tab. That path already works:
the callback URL is `/agents/hare-chat/{childAgentId}.{userId}/callback`, which
`isOAuthCallback` accepts as a single-segment instance route (`authorize.ts:37`). On the next
delegated turn the facet asks for descriptors and gets the newly ready tools. No browser or
`authorize.ts` changes are needed.

**Phase 2 (optional UX):** surface the sign-in in the parent thread without moving credentials:

- Add two parent `@callable()` methods: `getSubAgentMcpStatus()` enumerates declared sub-agents
  (`def.subAgents.agents`, display names from `#subAgents`) using the parent's trusted
  `userId`/`orgId`, calls each child top-level instance's `getMcpStatus()` over DO-RPC, and returns
  statuses tagged with the sub-agent id/name; `connectSubAgentMcpServer(subAgentId, name)` proxies
  a retry to the child top-level instance.
- The parent chat's `McpConnectionsNotice`/`McpConnection` UI (`mcp-connections.tsx`) renders a
  child-labeled row and opens the existing popup using the returned `authUrl`; Retry calls the
  proxy. `authUrl` remains only in this member-authorized UI response, never in `readMcpConnections`
  or model-visible text.
- Keep the parent's own server status unchanged and add this as a separate, additive payload so
  existing web/native consumers keep their shapes.

## Security checklist

- [ ] **Token ownership:** OAuth clients/tokens stay in the child's top-level DO via the SDK
  `addMcpServer`/`MCPClientManager` storage (`DurableObjectOAuthClientProvider`). The facet never
  reads token storage and receives only descriptors/results.
- [ ] **RPC boundary:** `listMcpToolDescriptors` and `callMcpTool` are not `@callable()` and only
  reachable through worker-internal DO stubs; every browser `/agents/*` request still passes
  `authorize()` with EdDSA connect-token claims. No change to `isOAuthCallback`.
- [ ] **No secret leakage:** descriptors exclude tokens, auth URLs, and connection errors; tool
  results keep the existing `capToolResult`/`redactToolResult` path. `getMcpConnections` keeps
  stripping `authUrl` (`mcp.ts`).
- [ ] **Identity binding:** target instance name is `${subAgentId}.${userId}` from the facet's
  `hare_sub_agent` row; org is checked by the facet's `#load` (and optional `expectedOrgId` at the
  RPC boundary); model output cannot choose the target agent/user/org.
- [ ] **Depth and org limits:** facet never resolves another facet's top-level instance; sub-agent
  tools remain absent in facets; suspended/missing agents fail `#load`; server URL checks
  (`mcpUrlProblem`, `#mcpProblem`) apply on both instances.
- [ ] **Approval fidelity:** the facet applies the child definition's approval modes and the parent
  browser cannot call `callMcpTool` directly; `never` is also rejected at the RPC.
- [ ] **Detached/background runs:** the top-level child instance owns persistent tokens and
  connections while the parent's alarm drives detached run recovery; RPC failures surface as tool
  errors and do not fall back to another instance's credentials.

## Phased implementation plan

### Phase 1 — Core runtime proxy

1. Add the `McpToolDescriptor` type and the two top-level-only, non-`@callable` RPC methods to
   `HareChat`; clamp timeout, enforce `#mcpProblem`, org, `approval !== 'never'`, and live
   connection checks.
2. Add the local descriptor-to-AI-SDK-tool converter using `z.fromJSONSchema`, the SDK key format,
   and `isError` → thrown error handling. Keep it a small focused module with unit tests.
3. In `#beforeTurnInner`, skip facet-local reconcile/wait; in `#turnTools`, use the proxy source
   for facets while keeping the top-level path byte-for-byte equivalent. Make facet
   `getMcpStatus`/`connectMcpServer` delegate defensively.
4. Add `apps/hare-agents/test/subagent-mcp.test.ts` (or extend `mcp-connections.test.ts`):
   - Seed a child agent with an OAuth fake MCP server (`fakeMcpServer({ origin, toolName, oauth:
     true })`) and a parent with a `subAgents` entry; sign in the child's top-level instance via
     the existing callback flow (status/`connectMcpServer` or simulated callback GET) and assert
     its tools reach the child facet's delegated turn and return a result through
     `callMcpTool` → parent reply.
   - Assert the parent instance has no MCP servers of its own, the child facet never exposes the
     token/sign-in URL, and descriptors contain no credential fields.
   - Assert a child without sign-in still answers its delegated task without MCP tools; removing
     the server from the child definition drops the tool on the next turn; a non-declared
     `serverId` and a `never` server are rejected by `callMcpTool`; `ask` yields `needsApproval`;
     wrong-org/suspended cases fail.
   - Extend the test worker only as needed to inspect a facet's turn tools (the existing
     `lastTurnToolsForTest` keyed by instance name is a starting point).
   - No `authorize.test.ts` change is expected; the child top-level callback uses the existing
     route shape.
5. Run focused tests and lint/format on changed files.

### Phase 2 — Parent-thread sign-in surfacing (if required by product)

1. Add `getSubAgentMcpStatus` and `connectSubAgentMcpServer` parent callables backed by the child
   top-level `getMcpStatus`/`connectMcpServer` DO-RPC methods (authUrl only in the member-authorized
   response; no authUrl in model-visible or external integration payloads).
2. Extend `mcp-connections.tsx` and chat notice to show child-labeled MCP rows with the existing
   popup sign-in; add component/server tests; check native chat settings parity separately.
3. Verify open popup flow through `hare-web` forwarding and `authorize.isOAuthCallback` for a child
   top-level instance name.

### Phase 3 — SDK convergence and docs

1. Replace the local proxy with `SharedMCPClient` if/when the installed `agents`/Think exports it;
   otherwise leave the small local module with a pointer to Think `docs/multi-chat.md`.
2. Update `docs/revamp/06-sdk-parity.md` only where an existing row's behavior changes (do not
   touch `## Summary` or unrelated rows; if touched, verify
   `nice -n 10 bun run test -- scripts/parity-summary.test.ts`). The existing `callbackPath` row
   remains accurate because the callback is still the top-level default route.
3. Separate doc follow-up: `docs/revamp/02-architecture.md:110` still says "Hare does not use
   facets in v1", already stale after A13; not changed here.

## Verification

This PR is docs-only. For it: `nice -n 10 bun run fmt:check` and `nice -n 10 bun run lint`.
For Phase 1 implementation: focused tests in `apps/hare-agents` (`mcp-connections.test.ts`,
`chat.test.ts`, new `subagent-mcp.test.ts`), then full suite once before opening the PR.

## Open questions

1. **Own instance vs parent inheritance.** Confirm Option C: a sub-agent uses the tokens of its own
   top-level member instance for its own `mcp.servers`. Should sub-agents also inherit the parent's
   MCP servers (Option B), or stay independent per definition? This design assumes independent
   definitions; inheriting would be a separate additive feature.
2. **Sign-in surfacing in Phase 1.** Is the child agent's own settings/chat sign-in enough for the
   first slice, or must the parent thread show a sign-in link as part of #413 acceptance? Phase 2
   adds the parent-thread notice; recommend shipping Phase 1 backend and deciding Phase 2 UX
   explicitly.
3. **Sub-agent `ask` approvals.** Verify how a child `needsApproval` tool call is presented to the
   parent thread through `agentTool` today. If child approvals do not surface in the parent chat,
   either document that limitation or route approval through the existing approval flow (separate
   slice).
4. **`SharedMCPClient` timing.** Build the ~40-line local proxy now (recommended; the gap is
   solvable without waiting) or wait for the SDK helper to be exported? The contract is small and
   testable, and can be swapped later.
5. **First-use wake/wait.** On first delegated use, `listMcpToolDescriptors` reconnects the child's
   top-level instance and may wait up to the child's `mcp.connectTimeoutMs` (capped at 15 s). Accept
   that latency versus failing fast with an explicit "sign in to child agent" state? Recommend
   reusing `connectTimeoutMs` to match top-level turn behavior.
6. **Non-OAuth child servers.** Centralize all child MCP servers in the top-level instance
   (recommended: one code path, persistent tokens, uniform removal/status), or leave non-OAuth
   servers on the facet's own `this.mcp`? Centralizing is simpler and avoids duplicate tool keys if
   both existed.
