# Hare MCP Server (K2 slice 2)

`hare-web` serves a stateless MCP endpoint at `/mcp`, generated from the `@hare/core` `operations`
registry (`packages/core/src/registry.ts`). It uses the Cloudflare Agents SDK's `createMcpHandler`
(`agents/mcp/server`).

## OAuth 2.1 Discovery & Client Registration

Better Auth's `oauthProvider` handles authorization, PKCE (`S256`), dynamic client registration,
and JWT access tokens bound to the target resource (RFC 8707):

- **Protected-resource metadata (RFC 9728):**
  `/.well-known/oauth-protected-resource` (and `/.well-known/oauth-protected-resource/mcp`)
- **Authorization-server metadata (RFC 8414):**
  `/.well-known/oauth-authorization-server`
- **Dynamic client registration (RFC 7591):**
  `POST /api/auth/oauth2/register` (public PKCE clients; `skip_consent` is rejected)
- **Consent screen:** `/oauth/consent` shows requested scopes in plain words alongside the
  organization the token will be restricted to.
- **Connected apps settings:** `/connected-apps` lists authorized OAuth clients and revokes them
  via `DELETE /api/v1/me/connected-apps/:consentId` (deleting consent, revoking refresh tokens,
  and deleting access tokens).

## Connecting & Audience Binding

Send MCP Streamable HTTP requests (`POST /mcp`) with either:

- **MCP OAuth bearer token** (`Authorization: Bearer <access_token>`), issued with
  `resource=<origin>/mcp` (`aud=<origin>/mcp`). Tokens minted for `/api/v1` are rejected at `/mcp`,
  and tokens minted for `/mcp` are rejected at `/api/v1`.
- **Browser session cookie** (requires a matching `Origin` header on `POST`, matching `/api/v1`'s
  CSRF check).

On every bearer request, `/mcp` verifies the JWT signature against D1's `jwks`, checks the user is
not banned, checks the OAuth client exists and is not disabled, and (for non-first-party clients)
checks that the user's `oauth_consent` row still exists. Revoking a connected app invalidates
previously minted JWTs immediately.

Error challenges follow RFC 6750 / RFC 9728:

- Unauthenticated: `401` with `WWW-Authenticate: Bearer realm="hare", resource_metadata="..."`
- Invalid/expired/revoked/wrong-audience token: `401` with `error="invalid_token"`
- Missing required scope: `403` with `error="insufficient_scope", scope="<required>"`

## Scopes & Exposed Tools

| Scope | Meaning | Tools |
|-------|---------|-------|
| `hare:read` | Read your workspace | `getMe`, `listConnectedApps`, `getLandingData`, `getSignInConfig`, `listAgents`, `listArchivedAgents`, `newAgentOptions`, `getAgentSettings`, `getAgentDefinition`, `getAgentSettingsSpec`, `listAgentVersions`, `getMcpConnections`², `listMembersAndInvites`, `getActivity`, `getUsageSummary`¹, `getDailySpend`, `listLedgerEntries` |
| `hare:write` | Make changes | `createAgent`, `duplicateAgent`, `setAgentPaused`, `setAgentArchived`, `saveAgentVersion`, `restoreAgentVersion`, `createInviteLink`, `inviteByEmail`, `revokeInvite`, `acceptInvite`, `setOrgTimezone` |
| `hare:admin` | Platform administration (platform admins only) | `listAdminOrgs`, `listAdminReconcileRuns`, `grantCredits`, `setOrgCaps`, `setOrgSuspended`, `setOrgVoice`, `getEmailSignInSettings`, `setEmailSignIn` |

Mutating tools carry `readOnlyHint: false`, and destructive tools (`revokeInvite`,
`setOrgSuspended`) carry `destructiveHint: true`.

Every tool call still runs through `@hare/core`'s `invoke()`, enforcing organization membership,
role checks, platform-admin checks, and input validation. A token scoped to an organization via
consent (`org_id` claim) cannot read or write any other organization, even if the user belongs to
both.

`hare:admin` cannot be granted to non-admin users during consent or consent updates.

> ¹ **Note:** `getUsageSummary` accepts an optional `detectedTimezone` parameter; if omitted it is
> strictly read-only. If an org owner/admin supplies a non-UTC `detectedTimezone` while the org's
> timezone is still default `UTC`, it persists that timezone (matching `/api/v1`).

> ² **Note:** `getMcpConnections` returns the signed-in member's connection state for each of an
> agent's MCP servers (`state`, `needsSignIn`, `error`) — never a token, and never the sign-in URL,
> which stays on the member's own chat socket.

## An Agent on Itself

With `tools.selfSettings` on (the default, `SELF_SETTINGS_DEFAULT` in `packages/definition/src/schema.ts`), an
agent has two tools over the same operations, bound to itself and to the member it is talking to:

- `hare_settings` reads its settings, the models and voices it could use, and its versions.
- `hare_change_settings` changes settings or restores a version. The member approves every call in chat, and no
  setting lifts that. On a call, in a scheduled, webhook, workflow or API run, and in a sub-agent, nobody can
  approve, so nothing is changed.

What it may change is the allowlist `SELF_EDITABLE` in `packages/definition/src/self-settings.ts`, checked on the
difference between the saved and the new definition. It cannot change approvals, add tools, MCP servers or
sub-agents, raise its spend cap, or move to a model no cap covers. It has no tool for keys, members, billing or
deleting. The tools run in process because the Agents SDK has no in-process transport for `createMcpHandler`
servers.

## Excluded Operations

Credential-minting and consent-management operations are intentionally excluded from `/mcp`:

- `createConnectToken` (mints WebSocket connect tokens)
- `revokeConnectedApp` (revoking connected apps is performed from Settings, not by an MCP token)
