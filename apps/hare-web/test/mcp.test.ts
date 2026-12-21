import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { operations } from '@hare/core'
import { createDb } from '@hare/data'
import { agents, modelCatalog, orgBilling } from '@hare/data/schema'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { NATIVE_CLIENT } from '../src/lib/auth'
import { requireMember } from '../src/lib/auth-guards'
import { auth, signUp } from './helpers'

const db = createDb(env.DB)
const BASE = 'https://hare.test'
const CHAT_MODEL = '@cf/test/mcp-priced'

/** Mutating operations intentionally omitted from the read-only `/mcp` server in K2 slice 1. */
const SKIPPED_MUTATING_OPS = [
	'createConnectToken',
	'createAgent',
	'saveAgentVersion',
	'createOrRotateWebhookEndpoint',
	'setWebhookEndpointEnabled',
	'deleteWebhookEndpoint',
	'createInviteLink',
	'revokeInvite',
	'acceptInvite',
	'setOrgTimezone',
	'grantCredits',
	'setOrgCaps',
	'setOrgSuspended',
	'setOrgVoice',
].sort()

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

async function nativeBearer(headers: Headers) {
	const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)))
	const challenge = base64url(
		await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
	)
	const authorizeUrl = `${BASE}/api/auth/oauth2/authorize?${new URLSearchParams({
		client_id: NATIVE_CLIENT.clientId,
		response_type: 'code',
		redirect_uri: NATIVE_CLIENT.redirectUri,
		scope: NATIVE_CLIENT.scopes.join(' '),
		state: 'mcp-test',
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

async function mcpRpc(
	body: Record<string, unknown>,
	opts: { token?: string; headers?: HeadersInit } = {},
) {
	const res = await exports.default.fetch(`${BASE}/mcp`, {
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
	return res
}

async function parseJsonRpc<T>(
	res: Response,
): Promise<{ result?: T; error?: { message: string } }> {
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

	it('explicitly lists the mutating operations skipped in K2 slice 1', () => {
		const mutating = operations
			.filter((op) => op.mutates)
			.map((op) => op.name)
			.sort()
		expect(mutating).toEqual(SKIPPED_MUTATING_OPS)
	})
})

describe('read-only /mcp server', () => {
	it('rejects unauthenticated requests with 401 and a Bearer WWW-Authenticate challenge', async () => {
		const res = await mcpRpc({ method: 'tools/list' })
		expect(res.status).toBe(401)
		const challenge = res.headers.get('www-authenticate') ?? ''
		expect(challenge).toContain('Bearer realm="hare"')
		expect(challenge).toContain('scope="openid profile email"')
		expect(challenge).toContain(
			`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`,
		)
		expect(res.headers.get('cache-control')).toBe('no-store')
	})

	it('rejects an invalid bearer token with 401 invalid_token challenge', async () => {
		const res = await mcpRpc({ method: 'tools/list' }, { token: 'not-a-valid-jwt' })
		expect(res.status).toBe(401)
		const challenge = res.headers.get('www-authenticate') ?? ''
		expect(challenge).toContain('Bearer realm="hare"')
		expect(challenge).toContain('error="invalid_token"')
		expect(challenge).toContain('scope="openid profile email"')
		expect(challenge).toContain(
			`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`,
		)
	})

	it('rejects cookie POST without a matching Origin (CSRF)', async () => {
		const owner = await signUp('mcp-csrf@example.com')
		const res = await mcpRpc(
			{ method: 'tools/list' },
			{ headers: Object.fromEntries(owner.headers) },
		)
		expect(res.status).toBe(403)
	})

	it('exposes only non-mutating operations in tools/list with read-only annotations', async () => {
		const owner = await signUp('mcp-list@example.com')
		const token = await nativeBearer(owner.headers)

		const res = await mcpRpc({ method: 'tools/list' }, { token })
		expect(res.status).toBe(200)
		expect(res.headers.get('cache-control')).toBe('no-store')

		const rpc = await parseJsonRpc<{
			tools: Array<{
				name: string
				inputSchema: { required?: string[]; properties?: Record<string, unknown> }
				annotations?: { readOnlyHint?: boolean }
			}>
		}>(res)
		expect(rpc.error).toBeUndefined()
		const tools = rpc.result?.tools ?? []
		const toolNames = tools.map((t) => t.name).sort()
		const expectedReadOps = operations
			.filter((op) => !op.mutates)
			.map((op) => op.name)
			.sort()
		expect(toolNames).toEqual(expectedReadOps)

		for (const skipped of SKIPPED_MUTATING_OPS) {
			expect(toolNames).not.toContain(skipped)
		}

		for (const tool of tools) {
			expect(tool.annotations?.readOnlyHint).toBe(true)
			const op = operations.find((o) => o.name === tool.name)
			if (op?.permission.kind === 'org') {
				expect(tool.inputSchema.properties).toHaveProperty('orgId')
				expect(tool.inputSchema.required).toContain('orgId')
			}
		}
	})

	it('executes a read tool call for a member via bearer and via cookie with Origin', async () => {
		const owner = await signUp('mcp-member@example.com')
		const { organizationId } = await requireMember({ auth, headers: owner.headers })
		const agentId = `agent-${crypto.randomUUID()}`
		await db.insert(agents).values({
			id: agentId,
			organizationId,
			name: 'MCP Helper',
			templateId: 'assistant',
		})
		await db
			.update(orgBilling)
			.set({ balanceMicroUsd: 500_000 })
			.where(eq(orgBilling.organizationId, organizationId))

		const token = await nativeBearer(owner.headers)
		const listRes = await mcpRpc(
			{
				method: 'tools/call',
				params: { name: 'listAgents', arguments: { orgId: organizationId } },
			},
			{ token },
		)
		expect(listRes.status).toBe(200)
		const listRpc = await parseJsonRpc<{
			isError?: boolean
			content: Array<{ type: string; text: string }>
			structuredContent?: { agents: Array<{ id: string; name: string }> }
		}>(listRes)
		expect(listRpc.result?.isError).not.toBe(true)
		expect(listRpc.result?.structuredContent?.agents.map((a) => a.name)).toContain('MCP Helper')

		const meRes = await mcpRpc(
			{ method: 'tools/call', params: { name: 'getMe', arguments: {} } },
			{ headers: { ...Object.fromEntries(owner.headers), origin: BASE } },
		)
		expect(meRes.status).toBe(200)
		const meRpc = await parseJsonRpc<{
			isError?: boolean
			structuredContent?: { user: { email: string } }
		}>(meRes)
		expect(meRpc.result?.isError).not.toBe(true)
		expect(meRpc.result?.structuredContent?.user.email).toBe('mcp-member@example.com')
	})

	it('forbids reading another org’s data and platform-admin tools for non-admins', async () => {
		const orgA = await signUp('mcp-orga@example.com')
		const orgB = await signUp('mcp-orgb@example.com')
		const { organizationId: orgBId } = await requireMember({ auth, headers: orgB.headers })
		const tokenA = await nativeBearer(orgA.headers)

		const crossOrgRes = await mcpRpc(
			{
				method: 'tools/call',
				params: { name: 'listAgents', arguments: { orgId: orgBId } },
			},
			{ token: tokenA },
		)
		expect(crossOrgRes.status).toBe(200)
		const crossOrgRpc = await parseJsonRpc<{
			isError?: boolean
			content: Array<{ type: string; text: string }>
		}>(crossOrgRes)
		expect(crossOrgRpc.result?.isError).toBe(true)
		expect(crossOrgRpc.result?.content[0]?.text).toContain('FORBIDDEN')

		const adminRes = await mcpRpc(
			{
				method: 'tools/call',
				params: { name: 'listAdminOrgs', arguments: {} },
			},
			{ token: tokenA },
		)
		expect(adminRes.status).toBe(200)
		const adminRpc = await parseJsonRpc<{
			isError?: boolean
			content: Array<{ type: string; text: string }>
		}>(adminRes)
		expect(adminRpc.result?.isError).toBe(true)
		expect(adminRpc.result?.content[0]?.text).toContain('FORBIDDEN')
	})

	it('rejects calling a skipped mutating operation', async () => {
		const owner = await signUp('mcp-nomut@example.com')
		const token = await nativeBearer(owner.headers)
		const res = await mcpRpc(
			{
				method: 'tools/call',
				params: {
					name: 'createAgent',
					arguments: { templateId: 'assistant', name: 'Nope', modelId: CHAT_MODEL },
				},
			},
			{ token },
		)
		expect(res.status).toBe(200)
		const rpc = await parseJsonRpc<{
			isError?: boolean
			error?: { message: string }
			content?: Array<{ type: string; text: string }>
		}>(res)
		expect(rpc.error !== undefined || rpc.result?.isError === true).toBe(true)
	})
})
