import { env } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { RATE_LIMIT_MESSAGE, type RateLimitBinding } from '@hare/kit'
import { applyD1Migrations } from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'
import { handleApiV1 } from '../src/lib/api-v1.server'
import { enforceAuthRateLimit } from '../src/lib/auth-guards'
import { handleMcpRequest } from '../src/lib/mcp.server'
import { auth, signUp } from './helpers'

function makeLimiter(limit: number): { binding: RateLimitBinding; keys: string[] } {
	const counts = new Map<string, number>()
	const keys: string[] = []
	return {
		keys,
		binding: {
			async limit({ key }) {
				keys.push(key)
				const count = counts.get(key) ?? 0
				if (count >= limit) return { success: false }
				counts.set(key, count + 1)
				return { success: true }
			},
		},
	}
}

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
})

describe('hare-web rate limiting', () => {
	it('fails open when bindings are absent (self-host safe)', async () => {
		const req = new Request('https://hare.test/api/auth/oauth2/token', {
			method: 'POST',
			headers: { 'cf-connecting-ip': '203.0.113.10' },
		})
		const limited = await enforceAuthRateLimit({ request: req, auth, rateLimitEnv: {} })
		expect(limited).toBeNull()
	})

	it('enforces per-IP and per-user limits on OAuth consent/auth routes', async () => {
		const { user, headers } = await signUp('rl-oauth@example.com')
		const { binding, keys } = makeLimiter(1)
		const rateLimitEnv = { RL_OAUTH: binding, HARE_RL_OAUTH_RETRY_AFTER: '30' }

		const req1Headers = new Headers(headers)
		req1Headers.set('cf-connecting-ip', '203.0.113.20')
		const first = await enforceAuthRateLimit({
			request: new Request('https://hare.test/api/auth/oauth2/consent', {
				method: 'POST',
				headers: req1Headers,
			}),
			auth,
			rateLimitEnv,
		})
		expect(first).toBeNull()
		expect(keys).toEqual(['ip:oauth:203.0.113.20', `user:oauth:${user.id}`])

		// Same signed-in user from a different IP still hits the per-user limit.
		const req2Headers = new Headers(headers)
		req2Headers.set('cf-connecting-ip', '203.0.113.21')
		const second = await enforceAuthRateLimit({
			request: new Request('https://hare.test/api/auth/oauth2/consent', {
				method: 'POST',
				headers: req2Headers,
			}),
			auth,
			rateLimitEnv,
		})
		expect(second?.status).toBe(429)
		expect(second?.headers.get('retry-after')).toBe('30')
		expect(await second?.json()).toEqual({
			error: 'TOO_MANY_REQUESTS',
			message: RATE_LIMIT_MESSAGE,
		})
	})

	it('returns 429 with Retry-After on /mcp when RL_MCP rejects', async () => {
		const { binding } = makeLimiter(0)
		const res = await handleMcpRequest(
			new Request('https://hare.test/mcp', {
				method: 'POST',
				headers: { 'cf-connecting-ip': '203.0.113.30' },
			}),
			{ rateLimitEnv: { RL_MCP: binding } },
		)
		expect(res.status).toBe(429)
		expect(res.headers.get('retry-after')).toBe('60')
		expect(res.headers.get('cache-control')).toBe('no-store')
		expect(await res.json()).toEqual({
			error: 'TOO_MANY_REQUESTS',
			message: RATE_LIMIT_MESSAGE,
		})
	})

	it('returns 429 with Retry-After on connect-token issuance when RL_CONNECT_TOKEN rejects', async () => {
		const { binding } = makeLimiter(0)
		const res = await handleApiV1({
			auth,
			db: createDb(env.DB),
			rateLimitEnv: { RL_CONNECT_TOKEN: binding },
			request: new Request('https://hare.test/api/v1/orgs/org-1/agents/agent-1/connect-token', {
				method: 'POST',
				headers: { 'cf-connecting-ip': '203.0.113.40' },
			}),
		})
		expect(res.status).toBe(429)
		expect(res.headers.get('retry-after')).toBe('60')
		expect(await res.json()).toEqual({
			error: 'TOO_MANY_REQUESTS',
			message: RATE_LIMIT_MESSAGE,
		})
	})
})
