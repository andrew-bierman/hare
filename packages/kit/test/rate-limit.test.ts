import { describe, expect, it } from 'vitest'
import {
	classifyRateLimitBucket,
	deriveRateLimitKeys,
	enforceRateLimit,
	enforceWeightedRateLimit,
	extractClientIp,
	isRateLimitActive,
	isRateLimitEnabled,
	RATE_LIMIT_BUCKETS,
	RATE_LIMIT_MESSAGE,
	type RateLimitBinding,
	rateLimitedResponse,
	resolveEffectiveRateLimits,
	resolveRetryAfterSeconds,
	resolveWeightedRateLimitStatus,
	WEIGHTED_RATE_LIMITS,
	weightedRateLimitDelta,
	weightedRateLimitWindowSeconds,
} from '../src/rate-limit'

function makeRequest(
	path: string,
	options?: { method?: string; headers?: Record<string, string> },
): Request {
	return new Request(`https://hare.test${path}`, {
		method: options?.method ?? 'GET',
		headers: options?.headers,
	})
}

function createMemoryLimiter(limit: number): {
	binding: RateLimitBinding
	calls: string[]
} {
	const counts = new Map<string, number>()
	const calls: string[] = []
	return {
		calls,
		binding: {
			async limit({ key }) {
				calls.push(key)
				const current = counts.get(key) ?? 0
				if (current >= limit) return { success: false }
				counts.set(key, current + 1)
				return { success: true }
			},
		},
	}
}

/** Counts weighted units, like Cloudflare's native Rate Limiting binding does. */
function createWeightedLimiter(limit: number): {
	binding: RateLimitBinding
	calls: Array<{ key: string; delta: number | undefined }>
} {
	const used = new Map<string, number>()
	const calls: Array<{ key: string; delta: number | undefined }> = []
	return {
		calls,
		binding: {
			async limit({ key, delta }) {
				calls.push({ key, delta })
				const units = delta ?? 1
				const spent = used.get(key) ?? 0
				if (spent + units > limit) return { success: false }
				used.set(key, spent + units)
				return { success: true }
			},
		},
	}
}

describe('rate-limit', () => {
	describe('classifyRateLimitBucket', () => {
		it('classifies sign-in/auth routes and skips passive auth reads', () => {
			expect(
				classifyRateLimitBucket(makeRequest('/api/auth/sign-in/email', { method: 'POST' })),
			).toBe('auth')
			expect(
				classifyRateLimitBucket(makeRequest('/api/auth/sign-up/email', { method: 'POST' })),
			).toBe('auth')
			expect(
				classifyRateLimitBucket(makeRequest('/api/auth/sign-in/social', { method: 'GET' })),
			).toBe('auth')
			expect(
				classifyRateLimitBucket(
					makeRequest('/api/auth/callback/github?code=abc', { method: 'GET' }),
				),
			).toBe('auth')
			expect(
				classifyRateLimitBucket(makeRequest('/api/auth/organization/create', { method: 'POST' })),
			).toBe('auth')
			expect(classifyRateLimitBucket(makeRequest('/api/auth/jwks', { method: 'GET' }))).toBeNull()
			expect(
				classifyRateLimitBucket(makeRequest('/api/auth/get-session', { method: 'GET' })),
			).toBeNull()
		})

		it('classifies OAuth token, register, consent, and authorize endpoints', () => {
			expect(
				classifyRateLimitBucket(makeRequest('/api/auth/oauth2/token', { method: 'POST' })),
			).toBe('oauth')
			expect(
				classifyRateLimitBucket(makeRequest('/api/auth/oauth2/register', { method: 'POST' })),
			).toBe('oauth')
			expect(
				classifyRateLimitBucket(makeRequest('/api/auth/oauth2/consent', { method: 'POST' })),
			).toBe('oauth')
			expect(
				classifyRateLimitBucket(makeRequest('/api/auth/oauth2/update-consent', { method: 'POST' })),
			).toBe('oauth')
			expect(classifyRateLimitBucket(makeRequest('/api/auth/oauth2/authorize?client_id=x'))).toBe(
				'oauth',
			)
		})

		it('classifies /mcp, connect-token, /api/v1 writes, and inbound webhooks', () => {
			expect(classifyRateLimitBucket(makeRequest('/mcp', { method: 'POST' }))).toBe('mcp')
			expect(classifyRateLimitBucket(makeRequest('/mcp', { method: 'GET' }))).toBe('mcp')
			expect(classifyRateLimitBucket(makeRequest('/mcp', { method: 'DELETE' }))).toBe('mcp')

			expect(
				classifyRateLimitBucket(
					makeRequest('/api/v1/agents/agent-1/connect-token', { method: 'POST' }),
				),
			).toBe('connect_token')
			expect(
				classifyRateLimitBucket(
					makeRequest('/api/v1/orgs/org-1/agents/agent-1/connect-token', { method: 'POST' }),
				),
			).toBe('connect_token')

			expect(
				classifyRateLimitBucket(makeRequest('/api/v1/orgs/org-1/agents', { method: 'POST' })),
			).toBe('api_write')
			expect(
				classifyRateLimitBucket(
					makeRequest('/api/v1/orgs/org-1/agents/a1/webhook', { method: 'PATCH' }),
				),
			).toBe('api_write')
			expect(
				classifyRateLimitBucket(
					makeRequest('/api/v1/orgs/org-1/invites/inv-1', { method: 'DELETE' }),
				),
			).toBe('api_write')
			expect(
				classifyRateLimitBucket(makeRequest('/api/v1/orgs/org-1/agents', { method: 'GET' })),
			).toBeNull()

			expect(
				classifyRateLimitBucket(makeRequest('/hooks/agents/agent-1/ep-1', { method: 'POST' })),
			).toBe('webhook')

			expect(classifyRateLimitBucket(makeRequest('/', { method: 'GET' }))).toBeNull()
			expect(classifyRateLimitBucket(makeRequest('/sign-in', { method: 'GET' }))).toBeNull()
		})
	})

	describe('extractClientIp and deriveRateLimitKeys', () => {
		it('uses CF-Connecting-IP and ignores spoofable forwarded headers', () => {
			expect(
				extractClientIp(
					makeRequest('/mcp', {
						headers: {
							'cf-connecting-ip': '203.0.113.10',
							'x-forwarded-for': '198.51.100.1',
						},
					}),
				),
			).toBe('203.0.113.10')

			expect(
				extractClientIp(
					makeRequest('/mcp', {
						headers: {
							'x-forwarded-for': '198.51.100.1',
							'x-real-ip': '198.51.100.2',
						},
					}),
				),
			).toBe('unknown')

			expect(
				extractClientIp(
					makeRequest('/mcp', {
						headers: { 'cf-connecting-ip': ' [2001:DB8::1] ' },
					}),
				),
			).toBe('2001:db8::1')
		})

		it('always keys on IP first and appends user/resource keys when provided', () => {
			const req = makeRequest('/mcp', {
				method: 'POST',
				headers: { 'cf-connecting-ip': '203.0.113.42' },
			})
			expect(deriveRateLimitKeys({ bucket: 'mcp', request: req })).toEqual(['ip:mcp:203.0.113.42'])
			expect(deriveRateLimitKeys({ bucket: 'mcp', request: req, userId: 'user-123' })).toEqual([
				'ip:mcp:203.0.113.42',
				'user:mcp:user-123',
			])
			expect(deriveRateLimitKeys({ bucket: 'webhook', request: req, resourceId: 'ep-9' })).toEqual([
				'ip:webhook:203.0.113.42',
				'resource:webhook:ep-9',
			])
			expect(
				deriveRateLimitKeys({ bucket: 'mcp', request: req, userId: '   ', resourceId: '' }),
			).toEqual(['ip:mcp:203.0.113.42'])
		})
	})

	describe('settings, Retry-After, and kill switch', () => {
		it('is enabled by default and treats HARE_RL_ENABLED="false" as a kill switch', () => {
			expect(isRateLimitEnabled({})).toBe(true)
			expect(isRateLimitEnabled({ HARE_RL_ENABLED: 'true' })).toBe(true)
			expect(isRateLimitEnabled({ HARE_RL_ENABLED: 'false' })).toBe(false)
			expect(isRateLimitEnabled({ HARE_RL_ENABLED: ' FALSE ' })).toBe(false)
		})

		it('resolves Retry-After from bucket env var, global env var, or catalog default', () => {
			expect(resolveRetryAfterSeconds({ env: {}, bucket: 'oauth' })).toBe(
				RATE_LIMIT_BUCKETS.oauth.defaultPeriodSeconds,
			)
			expect(
				resolveRetryAfterSeconds({ env: { HARE_RL_RETRY_AFTER: '30' }, bucket: 'oauth' }),
			).toBe(30)
			expect(
				resolveRetryAfterSeconds({
					env: { HARE_RL_RETRY_AFTER: '30', HARE_RL_OAUTH_RETRY_AFTER: '10' },
					bucket: 'oauth',
				}),
			).toBe(10)
			expect(
				resolveRetryAfterSeconds({
					env: { HARE_RL_OAUTH_RETRY_AFTER: 'not-a-number' },
					bucket: 'oauth',
				}),
			).toBe(60)
		})

		it('reports effective active status based on binding presence and kill switch', () => {
			const { binding } = createMemoryLimiter(5)
			const effective = resolveEffectiveRateLimits({
				RL_MCP: binding,
				HARE_RL_MCP_RETRY_AFTER: '10',
			})
			expect(effective.enabled).toBe(true)
			expect(effective.buckets.mcp.active).toBe(true)
			expect(effective.buckets.mcp.retryAfterSeconds).toBe(10)
			expect(effective.buckets.auth.active).toBe(false)
			expect(
				isRateLimitActive({ env: { RL_MCP: binding, HARE_RL_ENABLED: 'false' }, bucket: 'mcp' }),
			).toBe(false)
		})
	})

	describe('enforceRateLimit', () => {
		it('fails open safely when the binding is absent', async () => {
			const req = makeRequest('/api/auth/oauth2/token', {
				method: 'POST',
				headers: { 'cf-connecting-ip': '203.0.113.5' },
			})
			const res = await enforceRateLimit({ request: req, env: {} })
			expect(res).toBeNull()
		})

		it('returns 429 with Retry-After, Cache-Control: no-store, and standard JSON shape', async () => {
			const { binding } = createMemoryLimiter(1)
			const env = { RL_OAUTH: binding, HARE_RL_OAUTH_RETRY_AFTER: '45' }
			const headers = { 'cf-connecting-ip': '203.0.113.7' }

			const first = await enforceRateLimit({
				request: makeRequest('/api/auth/oauth2/token', { method: 'POST', headers }),
				env,
			})
			expect(first).toBeNull()

			const second = await enforceRateLimit({
				request: makeRequest('/api/auth/oauth2/token', { method: 'POST', headers }),
				env,
			})
			expect(second).not.toBeNull()
			expect(second?.status).toBe(429)
			expect(second?.headers.get('retry-after')).toBe('45')
			expect(second?.headers.get('cache-control')).toBe('no-store')
			expect(await second?.json()).toEqual({
				error: 'TOO_MANY_REQUESTS',
				message: RATE_LIMIT_MESSAGE,
			})
		})

		it('enforces per-user limits across multiple IPs without double-counting IP on the same request', async () => {
			const { binding, calls } = createMemoryLimiter(1)
			const env = { RL_MCP: binding }

			// Simulate edge check (no userId) followed by handler check (with userId) on same Request.
			const req1 = makeRequest('/mcp', {
				method: 'POST',
				headers: { 'cf-connecting-ip': '203.0.113.1' },
			})
			expect(await enforceRateLimit({ request: req1, env })).toBeNull()
			expect(await enforceRateLimit({ request: req1, env, userId: 'u-1' })).toBeNull()
			expect(calls).toEqual(['ip:mcp:203.0.113.1', 'user:mcp:u-1'])

			// Same user from a different IP hits the per-user limit.
			const req2 = makeRequest('/mcp', {
				method: 'POST',
				headers: { 'cf-connecting-ip': '203.0.113.2' },
			})
			expect(await enforceRateLimit({ request: req2, env })).toBeNull()
			const blocked = await enforceRateLimit({ request: req2, env, userId: 'u-1' })
			expect(blocked?.status).toBe(429)
			expect(blocked?.headers.get('retry-after')).toBe('60')
		})

		it('honors HARE_RL_ENABLED="false" kill switch even when binding is present', async () => {
			const { binding, calls } = createMemoryLimiter(0)
			const req = makeRequest('/api/v1/orgs/o1/agents', {
				method: 'POST',
				headers: { 'cf-connecting-ip': '203.0.113.9' },
			})
			expect(
				await enforceRateLimit({
					request: req,
					env: { RL_API_WRITE: binding, HARE_RL_ENABLED: 'false' },
				}),
			).toBeNull()
			expect(calls).toEqual([])
		})

		it('produces the expected 429 response helper shape', async () => {
			const res = rateLimitedResponse({ retryAfterSeconds: 60 })
			expect(res.status).toBe(429)
			expect(res.headers.get('retry-after')).toBe('60')
			expect(res.headers.get('cache-control')).toBe('no-store')
			expect(await res.json()).toEqual({
				error: 'TOO_MANY_REQUESTS',
				message: RATE_LIMIT_MESSAGE,
			})
		})
	})

	describe('weighted rate limits', () => {
		it('derives the unit cost and the window from the catalog', () => {
			const policy = WEIGHTED_RATE_LIMITS.push_test
			// 60 units a minute at 5 calls a minute: each call costs 12 units.
			expect(weightedRateLimitDelta(policy)).toBe(12)
			expect(weightedRateLimitWindowSeconds(policy)).toBe(60)
			expect(policy.binding).toBe('RL_API_WRITE')
		})

		it('spends from the binding allowance under its own key namespace', async () => {
			const { binding, calls } = createWeightedLimiter(60)
			const env = { RL_API_WRITE: binding }

			for (let index = 0; index < 5; index += 1) {
				expect(
					await enforceWeightedRateLimit({ env, policy: 'push_test', userId: 'user-1' }),
				).toBeNull()
			}
			const limited = await enforceWeightedRateLimit({
				env,
				policy: 'push_test',
				userId: 'user-1',
			})
			expect(limited).toEqual({ retryAfterSeconds: 60 })
			expect(calls).toHaveLength(6)
			expect(calls[0]).toEqual({ key: 'push_test:user-1', delta: 12 })
			// Another user keeps their own allowance.
			expect(
				await enforceWeightedRateLimit({ env, policy: 'push_test', userId: 'user-2' }),
			).toBeNull()
		})

		it('fails open when the binding is absent or the kill switch is off', async () => {
			expect(
				await enforceWeightedRateLimit({ env: {}, policy: 'push_test', userId: 'user-1' }),
			).toBeNull()
			const { binding, calls } = createWeightedLimiter(0)
			expect(
				await enforceWeightedRateLimit({
					env: { RL_API_WRITE: binding, HARE_RL_ENABLED: 'false' },
					policy: 'push_test',
					userId: 'user-1',
				}),
			).toBeNull()
			expect(calls).toEqual([])
		})

		it('reports the effective limit so settings can show it', () => {
			const { binding } = createWeightedLimiter(60)
			expect(resolveWeightedRateLimitStatus({ env: {}, policy: 'push_test' })).toEqual({
				active: false,
				maxCalls: 5,
				windowSeconds: 60,
			})
			expect(
				resolveWeightedRateLimitStatus({
					env: { RL_API_WRITE: binding },
					policy: 'push_test',
				}),
			).toEqual({ active: true, maxCalls: 5, windowSeconds: 60 })
			expect(
				resolveWeightedRateLimitStatus({
					env: { RL_API_WRITE: binding, HARE_RL_ENABLED: 'false' },
					policy: 'push_test',
				}).active,
			).toBe(false)
		})
	})
})
