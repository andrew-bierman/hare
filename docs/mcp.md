# Hare MCP Server (K2 slice 1)

`hare-web` serves a stateless, **read-only** MCP endpoint at `/mcp`, generated from the
`@hare/core` `operations` registry (`packages/core/src/registry.ts`). It uses the Cloudflare
Agents SDK's `createMcpHandler` (`agents/mcp/server`).

## Connecting

Send MCP Streamable HTTP requests (`POST /mcp`) with the same credentials accepted by `/api/v1`:

- **OAuth bearer token** (`Authorization: Bearer <access_token>`), issued via Better Auth's
  existing `oauthProvider` PKCE flow.
- **Session cookie** from a signed-in browser session (requires a matching `Origin` header on
  `POST`, matching `/api/v1`'s CSRF check).

Unauthenticated requests receive `401` with `WWW-Authenticate: Bearer realm="hare"`. Invalid or
expired bearer tokens receive `401` with `WWW-Authenticate: Bearer realm="hare", error="invalid_token", ...`.

Every tool call runs through `@hare/core`'s `invoke()`, reusing the exact same authentication,
organization membership, role, platform-admin, and Zod input validation checks as `/api/v1`.
Authorization or validation failures return an MCP tool error (`isError: true`).

## What is exposed (read-only operations)

Every operation with `mutates: false` in `operations` is registered as an MCP tool with
`readOnlyHint: true`. Organization-scoped tools (`permission.kind === 'org'`) add a required
`orgId` input parameter (replacing the `:orgId` path param used by `/api/v1`).

- Session & public: `getMe`, `getLandingData`, `getSignInConfig`
- Agents: `listAgents`, `newAgentOptions`
- Settings: `getAgentSettings`, `getAgentDefinition`, `getAgentSettingsSpec`
- Members: `listMembersAndInvites`
- Usage: `getUsageSummary`¹, `getDailySpend`, `listLedgerEntries`
- Platform admin: `listAdminOrgs`, `listAdminReconcileRuns`

> ¹ **Note:** `getUsageSummary` accepts an optional `detectedTimezone` parameter; if omitted it is
> strictly read-only. If an org owner/admin supplies a non-UTC `detectedTimezone` while the org's
> timezone is still default `UTC`, it persists that timezone (matching `/api/v1`).

## What is NOT exposed yet (slice 2)

Mutating operations (`mutates: true`) are skipped in slice 1 (and asserted in
`apps/hare-web/test/mcp.test.ts`):

`createConnectToken`, `createAgent`, `saveAgentVersion`, `createInviteLink`, `revokeInvite`,
`acceptInvite`, `setOrgTimezone`, `grantCredits`, `setOrgCaps`, `setOrgSuspended`, `setOrgVoice`.

K2 slice 2 will add:

- Dedicated MCP OAuth client registration and `oauthProvider` consent flow
- Per-connection OAuth scopes (`read`, `write`, `admin`) and protected-resource metadata
  (`/.well-known/oauth-protected-resource`)
- Mutating operations gated by scope
- Per-agent MCP servers (chat with an agent as a tool, plus MCP Events via A10)
