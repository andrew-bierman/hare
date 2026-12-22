import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import {
	isMcpExcludedOperation,
	MCP_SCOPES,
	mcpAnnotationsForOperation,
	operations,
} from '@hare/core'
import { beforeAll, describe, expect, it } from 'vitest'
import { signUp } from './helpers'

const BASE = 'https://hare.test'
const REDIRECT_URI = 'http://127.0.0.1:43124/callback'
const EXPECTED_RESOURCE_METADATA = `${BASE}/.well-known/oauth-protected-resource/mcp`
const EXPECTED_SCOPE = MCP_SCOPES.join(' ')

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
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

async function nativeBearer(headers: Headers) {
	const regRes = await exports.default.fetch(`${BASE}/api/auth/oauth2/register`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			client_name: 'Conformance MCP Client',
			redirect_uris: [REDIRECT_URI],
			token_endpoint_auth_method: 'none',
			grant_types: ['authorization_code', 'refresh_token'],
			response_types: ['code'],
			scope: 'hare:read',
		}),
	})
	expect(regRes.status).toBe(200)
	const { client_id: clientId } = await regRes.json<{ client_id: string }>()

	const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)))
	const challenge = base64url(
		await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
	)
	let cookie = headers.get('cookie') ?? ''
	const authorizeUrl = `${BASE}/api/auth/oauth2/authorize?${new URLSearchParams({
		client_id: clientId,
		response_type: 'code',
		redirect_uri: REDIRECT_URI,
		scope: 'hare:read',
		state: 'mcp-conformance',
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
		new URL(consentJson.redirect_uri ?? consentJson.url ?? '', BASE).searchParams.get('code') ?? ''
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
			resource: `${BASE}/mcp`,
		}),
	})
	expect(tokensRes.status).toBe(200)
	const tokens = await tokensRes.json<{ access_token: string }>()
	return tokens.access_token
}

async function mcpPost(
	body: Record<string, unknown>,
	opts: { token?: string; headers?: HeadersInit; rawBody?: string } = {},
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
		body: opts.rawBody ?? JSON.stringify(body),
	})
}

async function parseJsonRpc<T>(res: Response): Promise<{
	jsonrpc?: string
	id?: unknown
	result?: T
	error?: { code: number; message: string; data?: unknown }
}> {
	const contentType = res.headers.get('content-type') ?? ''
	if (contentType.includes('text/event-stream')) {
		const text = await res.text()
		const dataLine = text.split('\n').find((line) => line.startsWith('data: ') && line.length > 6)
		if (!dataLine) throw new Error(`No data event in SSE response: ${text}`)
		return JSON.parse(dataLine.slice(6))
	}
	return res.json()
}

describe('/mcp server conformance (MCP 2025-11-25)', () => {
	describe('Origin validation (DNS rebinding protection)', () => {
		it.each([
			['disallowed domain', 'https://evil.example'],
			['scheme mismatch', 'http://hare.test'],
			['port mismatch', 'https://hare.test:8443'],
			['null origin', 'null'],
			['malformed origin', 'not-a-url'],
		])('rejects %s with 403 JSON-RPC error before auth', async (_label, origin) => {
			const res = await mcpPost(
				{ jsonrpc: '2.0', id: 1, method: 'tools/list' },
				{ headers: { origin } },
			)
			expect(res.status).toBe(403)
			expect(res.headers.get('cache-control')).toBe('no-store')
			const rpc = await parseJsonRpc(res)
			expect(rpc.jsonrpc).toBe('2.0')
			expect(rpc.error?.code).toBe(-32000)
			expect(rpc.error?.message).toMatch(/origin/i)
		})

		it('rejects disallowed Origin even with a valid Bearer token', async () => {
			const owner = await signUp('mcp-conf-origin@example.com')
			const token = await nativeBearer(owner.headers)
			const res = await mcpPost(
				{ jsonrpc: '2.0', id: 1, method: 'tools/list' },
				{ token, headers: { origin: 'https://attacker.example' } },
			)
			expect(res.status).toBe(403)
			const rpc = await parseJsonRpc(res)
			expect(rpc.jsonrpc).toBe('2.0')
			expect(rpc.error?.code).toBe(-32000)
		})

		it('allows matching configured Origin and absent Origin', async () => {
			const owner = await signUp('mcp-conf-okorigin@example.com')
			const token = await nativeBearer(owner.headers)

			const withOrigin = await mcpPost(
				{ jsonrpc: '2.0', id: 1, method: 'tools/list' },
				{ token, headers: { origin: BASE } },
			)
			expect(withOrigin.status).toBe(200)

			const withoutOrigin = await mcpPost(
				{ jsonrpc: '2.0', id: 2, method: 'tools/list' },
				{ token },
			)
			expect(withoutOrigin.status).toBe(200)
		})
	})

	describe('401 WWW-Authenticate challenge (RFC 9728 / RFC 6750)', () => {
		it('includes realm, scope, and resource_metadata when unauthenticated', async () => {
			const res = await mcpPost({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
			expect(res.status).toBe(401)
			expect(res.headers.get('cache-control')).toBe('no-store')
			const challenge = res.headers.get('www-authenticate') ?? ''
			expect(challenge).toContain('Bearer realm="hare"')
			expect(challenge).toContain(`scope="${EXPECTED_SCOPE}"`)
			expect(challenge).toContain(`resource_metadata="${EXPECTED_RESOURCE_METADATA}"`)
		})

		it('includes error="invalid_token", scope, and resource_metadata for invalid token', async () => {
			const res = await mcpPost(
				{ jsonrpc: '2.0', id: 1, method: 'tools/list' },
				{ token: 'invalid.jwt.token' },
			)
			expect(res.status).toBe(401)
			const challenge = res.headers.get('www-authenticate') ?? ''
			expect(challenge).toContain('error="invalid_token"')
			expect(challenge).toContain('error_description=')
			expect(challenge).toContain(`scope="${EXPECTED_SCOPE}"`)
			expect(challenge).toContain(`resource_metadata="${EXPECTED_RESOURCE_METADATA}"`)
		})
	})

	describe('Streamable HTTP lifecycle & protocol negotiation', () => {
		it('negotiates initialize and returns serverInfo and tools capability', async () => {
			const owner = await signUp('mcp-conf-init@example.com')
			const token = await nativeBearer(owner.headers)

			const res = await mcpPost(
				{
					jsonrpc: '2.0',
					id: 1,
					method: 'initialize',
					params: {
						protocolVersion: '2025-11-25',
						capabilities: {},
						clientInfo: { name: 'conformance-test', version: '1.0.0' },
					},
				},
				{ token },
			)
			expect(res.status).toBe(200)
			const rpc = await parseJsonRpc<{
				protocolVersion: string
				capabilities: { tools?: Record<string, unknown> }
				serverInfo: { name: string; version: string }
			}>(res)
			expect(rpc.error).toBeUndefined()
			expect(rpc.result?.protocolVersion).toBe('2025-11-25')
			expect(rpc.result?.capabilities.tools).toBeDefined()
			expect(rpc.result?.serverInfo.name).toBe('hare')
			expect(rpc.result?.serverInfo.version).toBe('2.0.0')
		})

		it('accepts notifications/initialized with 202 Accepted', async () => {
			const owner = await signUp('mcp-conf-notif@example.com')
			const token = await nativeBearer(owner.headers)

			const res = await mcpPost({ jsonrpc: '2.0', method: 'notifications/initialized' }, { token })
			expect(res.status).toBe(202)
		})

		it('returns 405 JSON-RPC error on GET and DELETE in stateless mode', async () => {
			const owner = await signUp('mcp-conf-methods@example.com')
			const token = await nativeBearer(owner.headers)

			for (const method of ['GET', 'DELETE'] as const) {
				const res = await exports.default.fetch(`${BASE}/mcp`, {
					method,
					headers: {
						accept: 'application/json, text/event-stream',
						authorization: `Bearer ${token}`,
					},
				})
				expect(res.status).toBe(405)
				const rpc = await parseJsonRpc(res)
				expect(rpc.jsonrpc).toBe('2.0')
				expect(rpc.error?.code).toBe(-32000)
			}
		})
	})

	describe('Tool annotations completeness', () => {
		it('sets title, readOnlyHint, destructiveHint, idempotentHint, and openWorldHint on every tool', async () => {
			const owner = await signUp('mcp-conf-ann@example.com')
			const token = await nativeBearer(owner.headers)

			const res = await mcpPost({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { token })
			expect(res.status).toBe(200)
			const rpc = await parseJsonRpc<{
				tools: Array<{
					name: string
					title?: string
					description?: string
					annotations?: {
						title?: string
						readOnlyHint?: boolean
						destructiveHint?: boolean
						idempotentHint?: boolean
						openWorldHint?: boolean
					}
				}>
			}>(res)
			const tools = rpc.result?.tools ?? []
			expect(tools.length).toBeGreaterThan(0)
			const opsByName = new Map(
				operations.filter((op) => !isMcpExcludedOperation(op)).map((op) => [op.name, op]),
			)
			for (const tool of tools) {
				const op = opsByName.get(tool.name)
				expect(op).toBeDefined()
				if (!op) continue
				const expected = mcpAnnotationsForOperation(op)
				expect(tool.title).toBe(tool.name)
				expect(tool.annotations?.title).toBe(expected.title)
				expect(tool.annotations?.readOnlyHint).toBe(expected.readOnlyHint)
				expect(tool.annotations?.destructiveHint).toBe(expected.destructiveHint)
				expect(tool.annotations?.idempotentHint).toBe(expected.idempotentHint)
				expect(tool.annotations?.openWorldHint).toBe(expected.openWorldHint)
			}
		})
	})

	describe('JSON-RPC 2.0 & HTTP error shapes', () => {
		it('returns JSON-RPC -32601 for unknown methods', async () => {
			const owner = await signUp('mcp-conf-err@example.com')
			const token = await nativeBearer(owner.headers)

			const res = await mcpPost({ jsonrpc: '2.0', id: 42, method: 'nonexistent/method' }, { token })
			const rpc = await parseJsonRpc(res)
			expect(rpc.jsonrpc).toBe('2.0')
			expect(rpc.error?.code).toBe(-32601)
			expect(typeof rpc.error?.message).toBe('string')
		})

		it('returns JSON-RPC -32700 for malformed JSON body', async () => {
			const owner = await signUp('mcp-conf-parse@example.com')
			const token = await nativeBearer(owner.headers)

			const res = await mcpPost({}, { token, rawBody: '{not json' })
			expect(res.status).toBe(400)
			const rpc = await parseJsonRpc(res)
			expect(rpc.jsonrpc).toBe('2.0')
			expect(rpc.error?.code).toBe(-32700)
		})

		it('returns 415 JSON-RPC error for non-JSON Content-Type', async () => {
			const owner = await signUp('mcp-conf-ct@example.com')
			const token = await nativeBearer(owner.headers)

			const res = await mcpPost(
				{ jsonrpc: '2.0', id: 1, method: 'tools/list' },
				{ token, headers: { 'content-type': 'text/plain' } },
			)
			expect(res.status).toBe(415)
			const rpc = await parseJsonRpc(res)
			expect(rpc.jsonrpc).toBe('2.0')
			expect(rpc.error?.code).toBe(-32000)
		})

		it('returns JSON-RPC 403 error on cookie CSRF failure', async () => {
			const owner = await signUp('mcp-conf-csrf@example.com')
			const res = await mcpPost(
				{ jsonrpc: '2.0', id: 1, method: 'tools/list' },
				{ headers: Object.fromEntries(owner.headers) },
			)
			expect(res.status).toBe(403)
			const rpc = await parseJsonRpc(res)
			expect(rpc.jsonrpc).toBe('2.0')
			expect(rpc.error?.code).toBe(-32000)
			expect(rpc.error?.data).toEqual({ status: 'FORBIDDEN' })
		})
	})
})
