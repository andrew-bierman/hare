import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import {
	isMcpExcludedOperation,
	MCP_EXCLUDED_OPERATIONS,
	mcpScopeForOperation,
	operations,
} from '@hare/core'
import { createDb } from '@hare/data'
import { user } from '@hare/data/auth-schema'
import { agents, modelCatalog, orgBilling } from '@hare/data/schema'
import { eq } from 'drizzle-orm'
import { SignJWT } from 'jose'
import { beforeAll, describe, expect, it } from 'vitest'
import { apiAudience, NATIVE_CLIENT } from '../src/lib/auth'
import { requireMember } from '../src/lib/auth-guards'
import { buildProtectedResourceMetadata } from '../src/lib/mcp.server'
import { auth, signUp } from './helpers'

const db = createDb(env.DB)
const BASE = 'https://hare.test'
const CHAT_MODEL = '@cf/test/mcp-priced'
const REDIRECT_URI = 'http://127.0.0.1:43123/callback'

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
	await db
		.insert(modelCatalog)
		.values({
			id: CHAT_MODEL,
			kind: 'chat',
			source: 'workers-ai',
			label: 'MCP Test Model',
			price: { input: 100_000, output: 300_000 },
			contextWindow: 128_000,
			functionCalling: true,
			fetchedAt: new Date(),
		})
		.onConflictDoNothing()
})

const base64url = (bytes: ArrayBuffer | Uint8Array) =>
	btoa(String.fromCharCode(...new Uint8Array(bytes)))
		.replace(/\+/g, '-')
		.replace(/\//g, '_')
		.replace(/=+$/, '')

function mergeCookies(existing: string | null, res: Response): string {
	const map = new Map<string, string>()
	for (const part of (existing ?? '').split(';')) {
		const trimmed = part.trim()
		if (!trimmed) continue
		const eqIdx = trimmed.indexOf('=')
		if (eqIdx > 0) map.set(trimmed.slice(0, eqIdx), trimmed)
	}
	const setCookies =
		typeof res.headers.getSetCookie === 'function'
			? res.headers.getSetCookie()
			: res.headers.get('set-cookie')
				? [res.headers.get('set-cookie') as string]
				: []
	for (const sc of setCookies) {
		const first = sc.split(';')[0]?.trim()
		if (!first) continue
		const eqIdx = first.indexOf('=')
		if (eqIdx > 0) map.set(first.slice(0, eqIdx), first)
	}
	return [...map.values()].join('; ')
}

async function pkcePair() {
	const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)))
	const challenge = base64url(
		await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
	)
	return { verifier, challenge }
}

async function nativeBearer(headers: Headers) {
	const { verifier, challenge } = await pkcePair()
	const authorizeUrl = `${BASE}/api/auth/oauth2/authorize?${new URLSearchParams({
		client_id: NATIVE_CLIENT.clientId,
		response_type: 'code',
		redirect_uri: NATIVE_CLIENT.redirectUri,
		scope: NATIVE_CLIENT.scopes.join(' '),
		state: 'native-test',
		code_challenge: challenge,
		code_challenge_method: 'S256',
	})}`
	const authRes = await exports.default.fetch(authorizeUrl, { headers, redirect: 'manual' })
	const code = new URL(authRes.headers.get('location') ?? '').searchParams.get('code') ?? ''
	const tokensRes = await exports.default.fetch(`${BASE}/api/auth/oauth2/token`, {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({
			client_id: NATIVE_CLIENT.clientId,
			grant_type: 'authorization_code',
			code,
			redirect_uri: NATIVE_CLIENT.redirectUri,
			code_verifier: verifier,
			resource: `${BASE}/api/v1`,
		}),
	})
	expect(tokensRes.status).toBe(200)
	const tokens = await tokensRes.json<{ access_token: string }>()
	return tokens.access_token
}

async function registerMcpClient(options: { name?: string; scope?: string } = {}) {
	const res = await exports.default.fetch(`${BASE}/api/auth/oauth2/register`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			client_name: options.name ?? 'Test MCP Client',
			redirect_uris: [REDIRECT_URI],
			token_endpoint_auth_method: 'none',
			grant_types: ['authorization_code', 'refresh_token'],
			response_types: ['code'],
			scope: options.scope ?? 'hare:read hare:write hare:admin offline_access',
		}),
	})
	expect(res.status).toBe(201)
	const body = await res.json<{ client_id: string }>()
	return body.client_id
}

async function mcpBearer(options: {
	headers: Headers
	clientId?: string
	scope: string
	resource?: string
}) {
	const clientId = options.clientId ?? (await registerMcpClient({ scope: options.scope }))
	const { verifier, challenge } = await pkcePair()
	let cookie = options.headers.get('cookie') ?? ''

	const authorizeUrl = `${BASE}/api/auth/oauth2/authorize?${new URLSearchParams({
		client_id: clientId,
		response_type: 'code',
		redirect_uri: REDIRECT_URI,
		scope: options.scope,
		state: 'mcp-test',
		code_challenge: challenge,
		code_challenge_method: 'S256',
	})}`

	const authRes = await exports.default.fetch(authorizeUrl, {
		headers: { cookie },
		redirect: 'manual',
	})
	cookie = mergeCookies(cookie, authRes)
	const location = authRes.headers.get('location') ?? ''

	let code = new URL(location, BASE).searchParams.get('code') ?? ''
	if (!code) {
		if (authRes.status === 403) {
			return { ok: false as const, consentRes: authRes, clientId }
		}
		expect(location).toContain('/oauth/consent')
		const oauthQuery = new URL(location, BASE).search.slice(1)
		const consentRes = await exports.default.fetch(`${BASE}/api/auth/oauth2/consent`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				origin: BASE,
				cookie,
			},
			body: JSON.stringify({
				accept: true,
				scope: options.scope,
				oauth_query: oauthQuery,
			}),
		})
		if (consentRes.status !== 200) {
			return { ok: false as const, consentRes, clientId }
		}
		const consentJson = await consentRes.json<{ redirect_uri?: string; url?: string }>()
		const redirectTarget = consentJson.redirect_uri ?? consentJson.url ?? ''
		code = new URL(redirectTarget, BASE).searchParams.get('code') ?? ''
	}

	expect(code).toBeTruthy()
	const tokensRes = await exports.default.fetch(`${BASE}/api/auth/oauth2/token`, {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({
			client_id: clientId,
			grant_type: 'authorization_code',
			code,
			redirect_uri: REDIRECT_URI,
			code_verifier: verifier,
			resource: options.resource ?? `${BASE}/mcp`,
		}),
	})
	expect(tokensRes.status).toBe(200)
	const tokens = await tokensRes.json<{
		access_token: string
		refresh_token?: string
		scope?: string
	}>()
	return {
		ok: true as const,
		token: tokens.access_token,
		refreshToken: tokens.refresh_token,
		scope: tokens.scope,
		clientId,
	}
}

async function mcpRpc(
	body: Record<string, unknown>,
	opts: { token?: string; headers?: HeadersInit } = {},
) {
	return exports.default.fetch(`${BASE}/mcp`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			accept: 'application/json, text/event-stream',
			'mcp-protocol-version': '2025-11-25',
			...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
			...opts.headers,
		},
		body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...body }),
	})
}

async function parseJsonRpc<T>(
	res: Response,
): Promise<{ result?: T; error?: { code?: number; message: string } }> {
	const contentType = res.headers.get('content-type') ?? ''
	if (contentType.includes('text/event-stream')) {
		const text = await res.text()
		const dataLine = text.split('\n').find((line) => line.startsWith('data: ') && line.length > 6)
		if (!dataLine) throw new Error(`No data event in SSE response: ${text}`)
		return JSON.parse(dataLine.slice(6)) as { result?: T; error?: { message: string } }
	}
	return res.json<{ result?: T; error?: { message: string } }>()
}

describe('operations registry', () => {
	it('has unique names and lists every operation in OpenAPI', async () => {
		const names = operations.map((op) => op.name)
		expect(new Set(names).size).toBe(names.length)

		const res = await exports.default.fetch(`${BASE}/api/v1/openapi/json`)
		expect(res.status).toBe(200)
		const doc = await res.json<{
			paths: Record<string, Record<string, { operationId?: string }>>
		}>()

		const openApiOps = new Map<string, { method: string; path: string }>()
		for (const [path, methods] of Object.entries(doc.paths)) {
			for (const [method, info] of Object.entries(methods)) {
				if (info.operationId) {
					openApiOps.set(info.operationId, { method: method.toUpperCase(), path })
				}
			}
		}

		for (const op of operations) {
			const expectedPath = `/api/v1${op.http.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}')}`
			const actual = openApiOps.get(op.name)
			expect(actual, `operation "${op.name}" missing from OpenAPI`).toBeDefined()
			expect(actual?.method).toBe(op.http.method)
			expect(actual?.path).toBe(expectedPath)
		}
	})

	it('maps every non-excluded operation to an MCP scope', () => {
		for (const op of operations) {
			const scope = mcpScopeForOperation(op)
			if (op.permission.kind === 'platformAdmin') {
				expect(scope).toBe('hare:admin')
			} else if (op.mutates) {
				expect(scope).toBe('hare:write')
			} else {
				expect(scope).toBe('hare:read')
			}
		}
	})
})

describe('OAuth discovery & dynamic client registration', () => {
	it('serves RFC 9728 protected-resource metadata at root and /mcp suffix', async () => {
		for (const path of [
			'/.well-known/oauth-protected-resource',
			'/.well-known/oauth-protected-resource/mcp',
		]) {
			const res = await exports.default.fetch(`${BASE}${path}`)
			expect(res.status).toBe(200)
			const meta = await res.json<{
				resource: string
				authorization_servers: string[]
				scopes_supported: string[]
				bearer_methods_supported: string[]
			}>()
			expect(meta.resource).toBe(`${BASE}/mcp`)
			expect(meta.authorization_servers).toEqual([`${BASE}/api/auth`])
			expect(meta.scopes_supported).toEqual([
				'hare:read',
				'hare:write',
				'hare:admin',
				'offline_access',
			])
			expect(meta.bearer_methods_supported).toContain('header')
		}
		expect(buildProtectedResourceMetadata(BASE).scopes_supported).toContain('offline_access')
	})

	it('serves RFC 8414 authorization-server metadata with PKCE and DCR', async () => {
		const res = await exports.default.fetch(`${BASE}/.well-known/oauth-authorization-server`)
		expect(res.status).toBe(200)
		const meta = await res.json<{
			issuer: string
			authorization_endpoint: string
			token_endpoint: string
			registration_endpoint: string
			code_challenge_methods_supported: string[]
			scopes_supported: string[]
		}>()
		expect(meta.issuer).toBe(`${BASE}/api/auth`)
		expect(meta.authorization_endpoint).toContain('/oauth2/authorize')
		expect(meta.token_endpoint).toContain('/oauth2/token')
		expect(meta.registration_endpoint).toContain('/oauth2/register')
		expect(meta.code_challenge_methods_supported).toContain('S256')
		expect(meta.scopes_supported).toContain('hare:read')
		expect(meta.scopes_supported).toContain('hare:write')
		expect(meta.scopes_supported).toContain('hare:admin')
	})

	it('rejects dynamic client registration trying to set skip_consent', async () => {
		const res = await exports.default.fetch(`${BASE}/api/auth/oauth2/register`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				client_name: 'Evil Client',
				redirect_uris: [REDIRECT_URI],
				token_endpoint_auth_method: 'none',
				skip_consent: true,
			}),
		})
		expect(res.status).toBeGreaterThanOrEqual(400)
	})
})

describe('/mcp auth, audience binding, scopes, and annotations', () => {
	it('rejects unauthenticated requests with 401 and resource_metadata', async () => {
		const res = await mcpRpc({ method: 'tools/list' })
		expect(res.status).toBe(401)
		const challenge = res.headers.get('www-authenticate') ?? ''
		expect(challenge).toContain('Bearer realm="hare"')
		expect(challenge).toContain('scope="hare:read hare:write hare:admin"')
		expect(challenge).toContain(
			`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`,
		)
		expect(res.headers.get('cache-control')).toBe('no-store')
	})

	it('rejects wrong audience tokens in both directions (/api/v1 vs /mcp)', async () => {
		const owner = await signUp('mcp-aud@example.com')
		const apiToken = await nativeBearer(owner.headers)
		const mcpResult = await mcpBearer({ headers: owner.headers, scope: 'hare:read' })
		expect(mcpResult.ok).toBe(true)
		if (!mcpResult.ok) return

		// /api/v1 token MUST be rejected at /mcp
		const wrongAtMcp = await mcpRpc({ method: 'tools/list' }, { token: apiToken })
		expect(wrongAtMcp.status).toBe(401)
		expect(wrongAtMcp.headers.get('www-authenticate')).toContain('error="invalid_token"')

		// /mcp token MUST be rejected at /api/v1
		const wrongAtApi = await exports.default.fetch(`${BASE}/api/v1/me`, {
			headers: { authorization: `Bearer ${mcpResult.token}` },
		})
		expect(wrongAtApi.status).toBe(401)
	})

	it('rejects cookie POST without a matching Origin (CSRF)', async () => {
		const owner = await signUp('mcp-csrf@example.com')
		const res = await mcpRpc(
			{ method: 'tools/list' },
			{ headers: Object.fromEntries(owner.headers) },
		)
		expect(res.status).toBe(403)
	})

	it('exposes read & write tools with accurate annotations and excludes credential ops', async () => {
		const owner = await signUp('mcp-list@example.com')
		const issued = await mcpBearer({ headers: owner.headers, scope: 'hare:read' })
		expect(issued.ok).toBe(true)
		if (!issued.ok) return

		const res = await mcpRpc({ method: 'tools/list' }, { token: issued.token })
		expect(res.status).toBe(200)
		const rpc = await parseJsonRpc<{
			tools: Array<{
				name: string
				annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean }
			}>
		}>(res)
		const tools = rpc.result?.tools ?? []
		const names = tools.map((t) => t.name).sort()
		const expected = operations
			.filter((op) => !isMcpExcludedOperation(op))
			.map((op) => op.name)
			.sort()
		expect(names).toEqual(expected)

		for (const excluded of MCP_EXCLUDED_OPERATIONS) {
			expect(names).not.toContain(excluded)
		}

		const byName = new Map(tools.map((t) => [t.name, t]))
		expect(byName.get('listAgents')?.annotations?.readOnlyHint).toBe(true)
		expect(byName.get('createAgent')?.annotations?.readOnlyHint).toBe(false)
		expect(byName.get('revokeInvite')?.annotations?.readOnlyHint).toBe(false)
		expect(byName.get('revokeInvite')?.annotations?.destructiveHint).toBe(true)
		expect(byName.get('setOrgSuspended')?.annotations?.destructiveHint).toBe(true)
	})

	it('returns 403 insufficient_scope with WWW-Authenticate when read token calls write tool', async () => {
		const owner = await signUp('mcp-scope@example.com')
		const { organizationId } = await requireMember({ auth, headers: owner.headers })
		const issued = await mcpBearer({ headers: owner.headers, scope: 'hare:read' })
		expect(issued.ok).toBe(true)
		if (!issued.ok) return

		const res = await mcpRpc(
			{
				method: 'tools/call',
				params: {
					name: 'createAgent',
					arguments: {
						orgId: organizationId,
						templateId: 'assistant',
						name: 'Should Fail',
						modelId: CHAT_MODEL,
					},
				},
			},
			{ token: issued.token },
		)
		expect(res.status).toBe(403)
		const challenge = res.headers.get('www-authenticate') ?? ''
		expect(challenge).toContain('error="insufficient_scope"')
		expect(challenge).toContain('scope="hare:write"')
		expect(challenge).toContain(
			`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`,
		)

		// Also verify write-only token calling platform-admin tool gets 403 insufficient_scope hare:admin
		const writeIssued = await mcpBearer({ headers: owner.headers, scope: 'hare:read hare:write' })
		expect(writeIssued.ok).toBe(true)
		if (!writeIssued.ok) return

		const adminRes = await mcpRpc(
			{
				method: 'tools/call',
				params: { name: 'listAdminOrgs', arguments: {} },
			},
			{ token: writeIssued.token },
		)
		expect(adminRes.status).toBe(403)
		expect(adminRes.headers.get('www-authenticate')).toContain('error="insufficient_scope"')
		expect(adminRes.headers.get('www-authenticate')).toContain('scope="hare:admin"')
	})

	it('blocks scope escalation: non-admin cannot be granted hare:admin', async () => {
		const nonAdmin = await signUp('mcp-nonadmin@example.com')
		const attempt = await mcpBearer({
			headers: nonAdmin.headers,
			scope: 'hare:read hare:admin',
		})
		expect(attempt.ok).toBe(false)
		if (attempt.ok) return
		expect(attempt.consentRes.status).toBe(403)
	})

	it('allows hare:write to create an agent and blocks cross-org writes even for multi-org owner', async () => {
		const owner = await signUp('mcp-write@example.com')
		const { organizationId: orgAId } = await requireMember({ auth, headers: owner.headers })
		const orgB = await auth.api.createOrganization({
			headers: owner.headers,
			body: { name: 'Second Org', slug: `second-${crypto.randomUUID().slice(0, 8)}` },
		})
		expect(orgB?.id).toBeTruthy()
		const orgBId = orgB?.id

		// Ensure active org is Org A when authorizing the MCP client
		await auth.api.setActiveOrganization({
			headers: owner.headers,
			body: { organizationId: orgAId },
		})
		await db
			.update(orgBilling)
			.set({ balanceMicroUsd: 500_000 })
			.where(eq(orgBilling.organizationId, orgAId))

		const issued = await mcpBearer({ headers: owner.headers, scope: 'hare:read hare:write' })
		expect(issued.ok).toBe(true)
		if (!issued.ok) return

		// Authorized write to Org A succeeds
		const okRes = await mcpRpc(
			{
				method: 'tools/call',
				params: {
					name: 'createAgent',
					arguments: {
						orgId: orgAId,
						templateId: 'assistant',
						name: 'MCP Created',
						modelId: CHAT_MODEL,
					},
				},
			},
			{ token: issued.token },
		)
		expect(okRes.status).toBe(200)
		const okRpc = await parseJsonRpc<{
			isError?: boolean
			structuredContent?: { id: string }
		}>(okRes)
		expect(okRpc.result?.isError).not.toBe(true)
		const createdId = okRpc.result?.structuredContent?.id
		expect(createdId).toBeTruthy()
		const [agentRow] = await db
			.select()
			.from(agents)
			.where(eq(agents.id, createdId as string))
		expect(agentRow?.organizationId).toBe(orgAId)

		// Cross-org write to Org B MUST fail even though user owns Org B too
		const crossRes = await mcpRpc(
			{
				method: 'tools/call',
				params: {
					name: 'setOrgTimezone',
					arguments: { orgId: orgBId, timezone: 'America/New_York' },
				},
			},
			{ token: issued.token },
		)
		expect(crossRes.status).toBe(200)
		const crossRpc = await parseJsonRpc<{
			isError?: boolean
			content: Array<{ type: string; text: string }>
		}>(crossRes)
		expect(crossRpc.result?.isError).toBe(true)
		expect(crossRpc.result?.content[0]?.text).toContain('FORBIDDEN')
	})

	it('immediately rejects a previously minted JWT after the connected client is revoked', async () => {
		const owner = await signUp('mcp-revoke@example.com')
		const issued = await mcpBearer({
			headers: owner.headers,
			scope: 'hare:read',
		})
		expect(issued.ok).toBe(true)
		if (!issued.ok) return

		// Works before revocation
		const before = await mcpRpc(
			{ method: 'tools/call', params: { name: 'getMe', arguments: {} } },
			{ token: issued.token },
		)
		expect(before.status).toBe(200)

		// List connected apps via /api/v1
		const listRes = await exports.default.fetch(`${BASE}/api/v1/me/connected-apps`, {
			headers: owner.headers,
		})
		expect(listRes.status).toBe(200)
		const { apps } = await listRes.json<{
			apps: Array<{ consentId: string; clientId: string; scopes: string[] }>
		}>()
		const match = apps.find((a) => a.clientId === issued.clientId)
		expect(match).toBeDefined()
		expect(match?.scopes).toContain('hare:read')

		// Revoke it
		const revokeRes = await exports.default.fetch(
			`${BASE}/api/v1/me/connected-apps/${match?.consentId}`,
			{
				method: 'DELETE',
				headers: { ...Object.fromEntries(owner.headers), origin: BASE },
			},
		)
		expect(revokeRes.status).toBe(200)

		// Same JWT is now immediately rejected at /mcp
		const after = await mcpRpc(
			{ method: 'tools/call', params: { name: 'getMe', arguments: {} } },
			{ token: issued.token },
		)
		expect(after.status).toBe(401)
		expect(after.headers.get('www-authenticate')).toContain('error="invalid_token"')
	})

	it('allows a platform admin with hare:admin scope to call platform admin tools', async () => {
		const adminUser = await signUp('mcp-admin@example.com')
		const meRes = await exports.default.fetch(`${BASE}/api/v1/me`, { headers: adminUser.headers })
		const me = await meRes.json<{ user: { id: string } }>()
		await db.update(user).set({ role: 'admin' }).where(eq(user.id, me.user.id))

		const issued = await mcpBearer({
			headers: adminUser.headers,
			scope: 'hare:read hare:admin',
		})
		expect(issued.ok).toBe(true)
		if (!issued.ok) return

		const res = await mcpRpc(
			{ method: 'tools/call', params: { name: 'listAdminOrgs', arguments: {} } },
			{ token: issued.token },
		)
		expect(res.status).toBe(200)
		const rpc = await parseJsonRpc<{ isError?: boolean }>(res)
		expect(rpc.result?.isError).not.toBe(true)
	})

	it('rejects a DCR MCP client requesting resource=/api/v1 at /oauth2/token', async () => {
		const owner = await signUp('mcp-api-aud@example.com')
		const clientId = await registerMcpClient({ scope: 'hare:read' })
		const { verifier, challenge } = await pkcePair()
		let cookie = owner.headers.get('cookie') ?? ''

		const authorizeUrl = `${BASE}/api/auth/oauth2/authorize?${new URLSearchParams({
			client_id: clientId,
			response_type: 'code',
			redirect_uri: REDIRECT_URI,
			scope: 'hare:read',
			state: 'mcp-api-aud',
			code_challenge: challenge,
			code_challenge_method: 'S256',
		})}`
		const authRes = await exports.default.fetch(authorizeUrl, {
			headers: { cookie },
			redirect: 'manual',
		})
		cookie = mergeCookies(cookie, authRes)
		const location = authRes.headers.get('location') ?? ''
		const oauthQuery = new URL(location, BASE).search.slice(1)
		const consentRes = await exports.default.fetch(`${BASE}/api/auth/oauth2/consent`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: BASE, cookie },
			body: JSON.stringify({ accept: true, scope: 'hare:read', oauth_query: oauthQuery }),
		})
		expect(consentRes.status).toBe(200)
		const consentJson = await consentRes.json<{ redirect_uri?: string; url?: string }>()
		const code =
			new URL(consentJson.redirect_uri ?? consentJson.url ?? '', BASE).searchParams.get('code') ??
			''
		expect(code).toBeTruthy()

		const tokensRes = await exports.default.fetch(`${BASE}/api/auth/oauth2/token`, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				client_id: clientId,
				grant_type: 'authorization_code',
				code,
				redirect_uri: REDIRECT_URI,
				code_verifier: verifier,
				resource: apiAudience(BASE),
			}),
		})
		expect(tokensRes.status).toBeGreaterThanOrEqual(400)
	})

	it('rejects a JWT with /api/v1 audience from a non-native client at /api/v1', async () => {
		const owner = await signUp('mcp-non-native-v1@example.com')
		const { organizationId } = await requireMember({ auth, headers: owner.headers })

		// Ensure JWKS has an active EdDSA keypair
		await nativeBearer(owner.headers)
		const authContext = await auth.$context
		const jwkRows = await db.query.jwks.findMany({ limit: 1 })
		const jwkRow = jwkRows[0]
		expect(jwkRow).toBeDefined()
		const { symmetricDecrypt } = await import('better-auth/crypto')
		const { importJWK } = await import('jose')
		const privateWebKey = await symmetricDecrypt({
			key: authContext.secret,
			data: JSON.parse(jwkRow?.privateKey),
		})
		const privateJwk = JSON.parse(privateWebKey) as JsonWebKey & { kid?: string }
		const publicJwk = JSON.parse(jwkRow?.publicKey) as JsonWebKey & { kid?: string }
		const kid = privateJwk.kid ?? publicJwk.kid ?? jwkRow?.id
		const privateKey = await importJWK(privateJwk, 'EdDSA')
		const forgedNonNativeToken = await new SignJWT({
			sub: owner.user.id,
			azp: 'some-dcr-mcp-client',
			scope: 'hare:read',
			org_id: organizationId,
		})
			.setProtectedHeader({ alg: 'EdDSA', ...(kid ? { kid } : {}) })
			.setIssuer(authContext.baseURL)
			.setAudience(apiAudience(BASE))
			.setIssuedAt()
			.setExpirationTime('5m')
			.sign(privateKey)

		// /api/v1 catalog (requireBearer)
		const catalogRes = await exports.default.fetch(`${BASE}/api/v1/catalog/chat`, {
			headers: { authorization: `Bearer ${forgedNonNativeToken}` },
		})
		expect(catalogRes.status).toBe(401)

		// /api/v1/me (resolveApiPrincipal)
		const meRes = await exports.default.fetch(`${BASE}/api/v1/me`, {
			headers: { authorization: `Bearer ${forgedNonNativeToken}` },
		})
		expect(meRes.status).toBe(401)
	})

	it('blocks hare:admin consent for a non-admin when scope is omitted', async () => {
		const target = await signUp('mcp-nonadmin-omit@example.com')
		// Temporarily promote so /oauth2/authorize redirects to /oauth/consent with a signed oauth_query
		await db.update(user).set({ role: 'admin' }).where(eq(user.id, target.user.id))
		const clientId = await registerMcpClient({ scope: 'hare:read hare:admin' })
		const { challenge } = await pkcePair()
		let cookie = target.headers.get('cookie') ?? ''

		const authorizeUrl = `${BASE}/api/auth/oauth2/authorize?${new URLSearchParams({
			client_id: clientId,
			response_type: 'code',
			redirect_uri: REDIRECT_URI,
			scope: 'hare:read hare:admin',
			state: 'mcp-omit',
			code_challenge: challenge,
			code_challenge_method: 'S256',
		})}`
		const authRes = await exports.default.fetch(authorizeUrl, {
			headers: { cookie },
			redirect: 'manual',
		})
		cookie = mergeCookies(cookie, authRes)
		const location = authRes.headers.get('location') ?? ''
		expect(location).toContain('/oauth/consent')
		const oauthQuery = new URL(location, BASE).search.slice(1)

		// Demote before submitting consent without `scope`
		await db.update(user).set({ role: 'user' }).where(eq(user.id, target.user.id))

		const consentRes = await exports.default.fetch(`${BASE}/api/auth/oauth2/consent`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: BASE, cookie },
			body: JSON.stringify({ accept: true, oauth_query: oauthQuery }),
		})
		expect(consentRes.status).toBe(403)
	})

	it('returns HTTP 403 insufficient_scope for JSON-RPC batch tool calls outside granted scopes', async () => {
		const owner = await signUp('mcp-batch-scope@example.com')
		const issued = await mcpBearer({ headers: owner.headers, scope: 'hare:read' })
		expect(issued.ok).toBe(true)
		if (!issued.ok) return

		const res = await exports.default.fetch(`${BASE}/mcp`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				accept: 'application/json, text/event-stream',
				authorization: `Bearer ${issued.token}`,
			},
			body: JSON.stringify([
				{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'getMe', arguments: {} } },
				{
					jsonrpc: '2.0',
					id: 2,
					method: 'tools/call',
					params: { name: 'createAgent', arguments: {} },
				},
			]),
		})
		expect(res.status).toBe(403)
		expect(res.headers.get('www-authenticate')).toContain('error="insufficient_scope"')
	})

	it('defaults dynamic client registration to hare:read + offline_access and issues refresh tokens', async () => {
		const owner = await signUp('mcp-dcr-default-offline@example.com')
		const regRes = await exports.default.fetch(`${BASE}/api/auth/oauth2/register`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				client_name: 'Default Scope MCP Client',
				redirect_uris: [REDIRECT_URI],
				token_endpoint_auth_method: 'none',
				grant_types: ['authorization_code', 'refresh_token'],
				response_types: ['code'],
			}),
		})
		expect(regRes.status).toBe(201)
		const reg = await regRes.json<{ client_id: string; scope?: string }>()
		const registeredScopes = (reg.scope ?? '').split(/\s+/).filter(Boolean)
		expect(registeredScopes).toContain('hare:read')
		expect(registeredScopes).toContain('offline_access')

		const { verifier, challenge } = await pkcePair()
		let cookie = owner.headers.get('cookie') ?? ''
		const authorizeUrl = `${BASE}/api/auth/oauth2/authorize?${new URLSearchParams({
			client_id: reg.client_id,
			response_type: 'code',
			redirect_uri: REDIRECT_URI,
			scope: 'hare:read offline_access',
			state: 'mcp-dcr-default',
			code_challenge: challenge,
			code_challenge_method: 'S256',
		})}`
		const authRes = await exports.default.fetch(authorizeUrl, {
			headers: { cookie },
			redirect: 'manual',
		})
		cookie = mergeCookies(cookie, authRes)
		const location = authRes.headers.get('location') ?? ''
		expect(location).toContain('/oauth/consent')
		const oauthQuery = new URL(location, BASE).search.slice(1)

		const consentRes = await exports.default.fetch(`${BASE}/api/auth/oauth2/consent`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: BASE, cookie },
			body: JSON.stringify({
				accept: true,
				scope: 'hare:read offline_access',
				oauth_query: oauthQuery,
			}),
		})
		expect(consentRes.status).toBe(200)
		const consentJson = await consentRes.json<{ redirect_uri?: string; url?: string }>()
		const code =
			new URL(consentJson.redirect_uri ?? consentJson.url ?? '', BASE).searchParams.get('code') ??
			''
		expect(code).toBeTruthy()

		const tokensRes = await exports.default.fetch(`${BASE}/api/auth/oauth2/token`, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				client_id: reg.client_id,
				grant_type: 'authorization_code',
				code,
				redirect_uri: REDIRECT_URI,
				code_verifier: verifier,
				resource: `${BASE}/mcp`,
			}),
		})
		expect(tokensRes.status).toBe(200)
		const tokens = await tokensRes.json<{
			access_token: string
			refresh_token?: string
			scope?: string
		}>()
		expect(tokens.refresh_token).toBeTruthy()
		expect((tokens.scope ?? '').split(/\s+/)).toContain('offline_access')
	})

	it('refreshes MCP tokens and tolerates concurrent refresh reuse within the grace window', async () => {
		const owner = await signUp('mcp-refresh-rotation@example.com')
		const issued = await mcpBearer({
			headers: owner.headers,
			scope: 'hare:read offline_access',
		})
		expect(issued.ok).toBe(true)
		if (!issued.ok) return
		expect(issued.refreshToken).toBeTruthy()
		const initialRefresh = issued.refreshToken as string

		const refreshParams = () =>
			new URLSearchParams({
				client_id: issued.clientId,
				grant_type: 'refresh_token',
				refresh_token: initialRefresh,
				resource: `${BASE}/mcp`,
			})

		const firstRefreshRes = await exports.default.fetch(`${BASE}/api/auth/oauth2/token`, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: refreshParams(),
		})
		expect(firstRefreshRes.status).toBe(200)
		const firstTokens = await firstRefreshRes.json<{
			access_token: string
			refresh_token?: string
		}>()
		expect(firstTokens.access_token).toBeTruthy()
		expect(firstTokens.refresh_token).toBeTruthy()
		expect(firstTokens.refresh_token).not.toBe(initialRefresh)

		// A concurrent client reusing the rotated refresh token within refreshTokenReuseInterval
		// receives the cached response instead of revoking the entire token family.
		const replayRefreshRes = await exports.default.fetch(`${BASE}/api/auth/oauth2/token`, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: refreshParams(),
		})
		expect(replayRefreshRes.status).toBe(200)
		const replayTokens = await replayRefreshRes.json<{
			access_token: string
			refresh_token?: string
		}>()
		expect(replayTokens.access_token).toBe(firstTokens.access_token)

		// The new rotated refresh token remains valid and usable.
		const nextRefreshRes = await exports.default.fetch(`${BASE}/api/auth/oauth2/token`, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				client_id: issued.clientId,
				grant_type: 'refresh_token',
				refresh_token: firstTokens.refresh_token as string,
				resource: `${BASE}/mcp`,
			}),
		})
		expect(nextRefreshRes.status).toBe(200)
		const nextTokens = await nextRefreshRes.json<{ access_token: string }>()
		const mcpRes = await mcpRpc(
			{ method: 'tools/call', params: { name: 'getMe', arguments: {} } },
			{ token: nextTokens.access_token },
		)
		expect(mcpRes.status).toBe(200)
	})
})
