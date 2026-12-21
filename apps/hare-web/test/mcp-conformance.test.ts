import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { NATIVE_CLIENT } from '../src/lib/auth'
import { signUp } from './helpers'

const BASE = 'https://hare.test'
const EXPECTED_RESOURCE_METADATA = `${BASE}/.well-known/oauth-protected-resource/mcp`
const EXPECTED_SCOPE = NATIVE_CLIENT.scopes.filter((s) => s !== 'offline_access').join(' ')

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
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
		state: 'mcp-conformance',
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
			expect(rpc.result?.serverInfo.version).toBe('1.0.0')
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
			for (const tool of tools) {
				expect(tool.title).toBe(tool.name)
				expect(tool.annotations?.title).toBe(tool.name)
				expect(tool.annotations?.readOnlyHint).toBe(true)
				expect(tool.annotations?.destructiveHint).toBe(false)
				expect(tool.annotations?.idempotentHint).toBe(true)
				expect(tool.annotations?.openWorldHint).toBe(false)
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
