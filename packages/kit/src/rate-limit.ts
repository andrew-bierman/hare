/**
 * Edge rate limiting backed by Cloudflare's native Workers Rate Limiting bindings
 * (`ratelimits` in `wrangler.jsonc`).
 *
 * Enforces per-IP and (when authenticated) per-user limits across Hare's sensitive
 * endpoints: sign-in/auth, OAuth token/register/consent, `/mcp`, `/api/v1` writes,
 * connect-token issuance, and inbound webhooks.
 *
 * Design invariants:
 * - Always keys on client IP (`CF-Connecting-IP` only, never spoofable `X-Forwarded-For`);
 *   never keys solely on an attacker-controlled parameter without also keying on IP.
 * - Fails open ONLY when the binding is absent (so self-hosted deployments without
 *   `ratelimits` configured continue to work) or when explicitly disabled via
 *   `HARE_RL_ENABLED="false"` (kill switch; enabled by default).
 */

export type RateLimitBucket = 'auth' | 'oauth' | 'mcp' | 'api_write' | 'connect_token' | 'webhook'

export type RateLimitBindingName =
	'RL_AUTH' | 'RL_OAUTH' | 'RL_MCP' | 'RL_API_WRITE' | 'RL_CONNECT_TOKEN' | 'RL_WEBHOOK'

export type RateLimitRetryAfterEnvVar =
	| 'HARE_RL_AUTH_RETRY_AFTER'
	| 'HARE_RL_OAUTH_RETRY_AFTER'
	| 'HARE_RL_MCP_RETRY_AFTER'
	| 'HARE_RL_API_WRITE_RETRY_AFTER'
	| 'HARE_RL_CONNECT_TOKEN_RETRY_AFTER'
	| 'HARE_RL_WEBHOOK_RETRY_AFTER'

/** Minimal shape of Cloudflare's `RateLimit` binding (`env.RL_*`). */
export interface RateLimitBinding {
	limit(options: { key: string; delta?: number }): Promise<{ success: boolean }>
}

export type RateLimitEnv = Partial<Record<RateLimitBindingName, RateLimitBinding>> &
	Partial<Record<RateLimitRetryAfterEnvVar, string>> & {
		/** Kill switch: enabled by default; set to `"false"` to disable edge rate limiting. */
		HARE_RL_ENABLED?: string
		/** Optional global `Retry-After` seconds override for 429 responses. */
		HARE_RL_RETRY_AFTER?: string
	}

export interface RateLimitBucketSpec {
	readonly bucket: RateLimitBucket
	readonly binding: RateLimitBindingName
	readonly namespaceId: string
	/** Default threshold configured in `wrangler.jsonc` (`simple.limit`). */
	readonly defaultLimit: number
	/** Default window in seconds configured in `wrangler.jsonc` (`simple.period`: 10 or 60). */
	readonly defaultPeriodSeconds: 10 | 60
	/** Env var overriding `Retry-After` seconds for this bucket. */
	readonly retryAfterEnvVar: RateLimitRetryAfterEnvVar
}

/**
 * Single catalog of Hare's rate-limit buckets. Binding names, namespace IDs, and
 * defaults here mirror `ratelimits` in `apps/hare-web/wrangler.jsonc` and
 * `apps/hare-agents/wrangler.jsonc`.
 */
export const RATE_LIMIT_BUCKETS: Readonly<Record<RateLimitBucket, RateLimitBucketSpec>> = {
	auth: {
		bucket: 'auth',
		binding: 'RL_AUTH',
		namespaceId: '2001',
		defaultLimit: 30,
		defaultPeriodSeconds: 60,
		retryAfterEnvVar: 'HARE_RL_AUTH_RETRY_AFTER',
	},
	oauth: {
		bucket: 'oauth',
		binding: 'RL_OAUTH',
		namespaceId: '2002',
		defaultLimit: 20,
		defaultPeriodSeconds: 60,
		retryAfterEnvVar: 'HARE_RL_OAUTH_RETRY_AFTER',
	},
	mcp: {
		bucket: 'mcp',
		binding: 'RL_MCP',
		namespaceId: '2003',
		defaultLimit: 60,
		defaultPeriodSeconds: 60,
		retryAfterEnvVar: 'HARE_RL_MCP_RETRY_AFTER',
	},
	api_write: {
		bucket: 'api_write',
		binding: 'RL_API_WRITE',
		namespaceId: '2004',
		defaultLimit: 60,
		defaultPeriodSeconds: 60,
		retryAfterEnvVar: 'HARE_RL_API_WRITE_RETRY_AFTER',
	},
	connect_token: {
		bucket: 'connect_token',
		binding: 'RL_CONNECT_TOKEN',
		namespaceId: '2005',
		defaultLimit: 30,
		defaultPeriodSeconds: 60,
		retryAfterEnvVar: 'HARE_RL_CONNECT_TOKEN_RETRY_AFTER',
	},
	webhook: {
		bucket: 'webhook',
		binding: 'RL_WEBHOOK',
		namespaceId: '2006',
		defaultLimit: 120,
		defaultPeriodSeconds: 60,
		retryAfterEnvVar: 'HARE_RL_WEBHOOK_RETRY_AFTER',
	},
}

export const RATE_LIMIT_MESSAGE = 'Rate limit exceeded. Please try again later.'

/**
 * Weighted per-operation limits.
 *
 * Cloudflare's Rate Limiting API counts one `limit()` call as one unit; `delta` lets an
 * expensive operation spend several units of the same allowance. These policies spend from an
 * existing binding's budget under their own key namespace, so their counter stays separate from
 * that binding's bucket counters and no extra binding is needed.
 */
export type WeightedRateLimitName = 'push_test'

export interface WeightedRateLimitSpec {
	/** Binding whose allowance the operation spends from. */
	readonly binding: RateLimitBindingName
	/** Key namespace; keeps this counter apart from the bucket counters of the same binding. */
	readonly namespace: string
	/** Calls allowed per window; the units each call costs are derived from the binding's limit. */
	readonly maxCallsPerPeriod: number
	/** Retry-After seconds sent with the 429. */
	readonly retryAfterSeconds: number
}

export const WEIGHTED_RATE_LIMITS: Readonly<Record<WeightedRateLimitName, WeightedRateLimitSpec>> =
	{
		// A test push encrypts and POSTs to every device the user subscribed: five a minute per user,
		// taken from RL_API_WRITE's 60 units a minute (12 units a call).
		push_test: {
			binding: 'RL_API_WRITE',
			namespace: 'push_test',
			maxCallsPerPeriod: 5,
			retryAfterSeconds: 60,
		},
	}

const MAX_IP_LENGTH = 64
const MAX_RETRY_AFTER_SECONDS = 86_400
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const CONNECT_TOKEN_PATH =
	/^\/api\/v1\/(?:agents\/[^/]+|orgs\/[^/]+\/agents\/[^/]+)\/connect-token$/
const AUTH_GET_PREFIXES = ['/api/auth/sign-in', '/api/auth/sign-up', '/api/auth/callback']

/** Tracks keys already checked for a given `Request` so edge + route checks never double-count. */
const checkedKeysByRequest = new WeakMap<Request, Set<string>>()

function parsePositiveInt(raw: string | undefined): number | null {
	if (!raw) return null
	const trimmed = raw.trim()
	if (!/^\d+$/.test(trimmed)) return null
	const parsed = Number.parseInt(trimmed, 10)
	if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_RETRY_AFTER_SECONDS) return null
	return parsed
}

/**
 * Whether edge rate limiting is enabled. On by default; only an explicit
 * `HARE_RL_ENABLED="false"` disables it (kill switch).
 */
export function isRateLimitEnabled(env: Pick<RateLimitEnv, 'HARE_RL_ENABLED'>): boolean {
	return env.HARE_RL_ENABLED?.trim().toLowerCase() !== 'false'
}

/** True when rate limiting is enabled and the bucket's native binding is bound on `env`. */
export function isRateLimitActive(options: {
	env: RateLimitEnv
	bucket: RateLimitBucket
}): boolean {
	if (!isRateLimitEnabled(options.env)) return false
	const binding = options.env[RATE_LIMIT_BUCKETS[options.bucket].binding]
	return typeof binding?.limit === 'function'
}

/** Resolves the effective `Retry-After` seconds for a bucket from env vars or catalog defaults. */
export function resolveRetryAfterSeconds(options: {
	env: RateLimitEnv
	bucket: RateLimitBucket
}): number {
	const spec = RATE_LIMIT_BUCKETS[options.bucket]
	return (
		parsePositiveInt(options.env[spec.retryAfterEnvVar]) ??
		parsePositiveInt(options.env.HARE_RL_RETRY_AFTER) ??
		spec.defaultPeriodSeconds
	)
}

export interface EffectiveBucketStatus {
	binding: RateLimitBindingName
	namespaceId: string
	active: boolean
	retryAfterSeconds: number
}

/** Returns the effective rate-limit configuration actually enforced for `env`. */
export function resolveEffectiveRateLimits(env: RateLimitEnv): {
	enabled: boolean
	buckets: Record<RateLimitBucket, EffectiveBucketStatus>
} {
	const enabled = isRateLimitEnabled(env)
	const buckets = {} as Record<RateLimitBucket, EffectiveBucketStatus>
	for (const spec of Object.values(RATE_LIMIT_BUCKETS)) {
		buckets[spec.bucket] = {
			binding: spec.binding,
			namespaceId: spec.namespaceId,
			active: isRateLimitActive({ env, bucket: spec.bucket }),
			retryAfterSeconds: resolveRetryAfterSeconds({ env, bucket: spec.bucket }),
		}
	}
	return { enabled, buckets }
}

/**
 * Units one call of a weighted policy costs: the binding's documented limit divided by the
 * calls the policy allows, so the effective call rate stays the same when the limit changes.
 */
export function weightedRateLimitDelta(policy: WeightedRateLimitSpec): number {
	const bucket = Object.values(RATE_LIMIT_BUCKETS).find((b) => b.binding === policy.binding)
	const limit = bucket?.defaultLimit ?? 1
	const calls = Math.max(1, policy.maxCallsPerPeriod)
	return Math.max(1, Math.ceil(limit / calls))
}

/** The window the weighted policy's calls are counted in, taken from the binding it spends from. */
export function weightedRateLimitWindowSeconds(policy: WeightedRateLimitSpec): number {
	const bucket = Object.values(RATE_LIMIT_BUCKETS).find((b) => b.binding === policy.binding)
	return bucket?.defaultPeriodSeconds ?? 60
}

/**
 * The effective limit for a weighted policy, so settings can show what is actually enforced:
 * whether the binding is bound and the kill switch is on, how many calls the window allows,
 * and how long the window is.
 */
export function resolveWeightedRateLimitStatus(options: {
	env: RateLimitEnv
	policy: WeightedRateLimitName
}): { active: boolean; maxCalls: number; windowSeconds: number } {
	const spec = WEIGHTED_RATE_LIMITS[options.policy]
	const binding = options.env[spec.binding]
	return {
		active:
			Boolean(binding) && typeof binding?.limit === 'function' && isRateLimitEnabled(options.env),
		maxCalls: spec.maxCallsPerPeriod,
		windowSeconds: weightedRateLimitWindowSeconds(spec),
	}
}

/**
 * Enforces a weighted limit for one signed-in user.
 *
 * Fails open only when the binding is absent (self-host without `ratelimits`) or when
 * `HARE_RL_ENABLED="false"` (kill switch), matching the bucket limits.
 */
export async function enforceWeightedRateLimit(options: {
	env: RateLimitEnv
	policy: WeightedRateLimitName
	userId: string
}): Promise<{ retryAfterSeconds: number } | null> {
	const spec = WEIGHTED_RATE_LIMITS[options.policy]
	if (!spec || !isRateLimitEnabled(options.env)) return null
	const binding = options.env[spec.binding]
	if (!binding || typeof binding.limit !== 'function') return null
	const outcome = await binding.limit({
		key: `${spec.namespace}:${options.userId}`,
		delta: weightedRateLimitDelta(spec),
	})
	if (outcome.success) return null
	return { retryAfterSeconds: spec.retryAfterSeconds }
}

/**
 * Extracts the client IP from Cloudflare's edge-set `CF-Connecting-IP` header.
 * Never trusts spoofable headers (`X-Forwarded-For`, `X-Real-IP`). Falls back to
 * `"unknown"` when absent (local dev / tests) so missing headers share a bucket.
 */
export function extractClientIp(request: Request): string {
	const raw = request.headers.get('cf-connecting-ip')?.trim()
	if (!raw) return 'unknown'
	const normalized = raw
		.replace(/^\[|\]$/g, '')
		.toLowerCase()
		.slice(0, MAX_IP_LENGTH)
	return normalized || 'unknown'
}

/** Maps an HTTP request to its rate-limit bucket, or `null` if the route is not rate-limited. */
export function classifyRateLimitBucket(request: Request): RateLimitBucket | null {
	const method = request.method.toUpperCase()
	let pathname: string
	try {
		pathname = new URL(request.url).pathname
	} catch {
		return null
	}

	if (pathname === '/mcp' || pathname.startsWith('/mcp/')) {
		return 'mcp'
	}

	if (pathname.startsWith('/api/auth/oauth2/')) {
		return 'oauth'
	}

	if (pathname.startsWith('/api/auth/')) {
		if (method !== 'GET' && method !== 'HEAD') return 'auth'
		for (const prefix of AUTH_GET_PREFIXES) {
			if (pathname === prefix || pathname.startsWith(`${prefix}/`)) return 'auth'
		}
		return null
	}

	if (method === 'POST' && CONNECT_TOKEN_PATH.test(pathname)) {
		return 'connect_token'
	}

	if (pathname.startsWith('/api/v1/') && WRITE_METHODS.has(method)) {
		return 'api_write'
	}

	if (pathname.startsWith('/hooks/agents/')) {
		return 'webhook'
	}

	return null
}

/**
 * Derives the rate-limit keys to check for a request.
 *
 * Always includes the IP key first so an attacker cannot bypass limits by varying
 * user-supplied parameters. When a verified `userId` or verified `resourceId` is
 * provided, appends a corresponding secondary key so a single actor or target
 * cannot bypass limits across multiple IPs.
 */
export function deriveRateLimitKeys(options: {
	bucket: RateLimitBucket
	request: Request
	userId?: string | null
	resourceId?: string | null
}): string[] {
	const ip = extractClientIp(options.request)
	const keys = [`ip:${options.bucket}:${ip}`]

	const userId = options.userId?.trim()
	if (userId) {
		keys.push(`user:${options.bucket}:${userId}`)
	}

	const resourceId = options.resourceId?.trim()
	if (resourceId) {
		keys.push(`resource:${options.bucket}:${resourceId}`)
	}

	return keys
}

/** Standard HTTP 429 response with `Retry-After` and `Cache-Control: no-store`. */
export function rateLimitedResponse(options: {
	retryAfterSeconds: number
	message?: string
}): Response {
	return Response.json(
		{
			error: 'TOO_MANY_REQUESTS',
			message: options.message ?? RATE_LIMIT_MESSAGE,
		},
		{
			status: 429,
			headers: {
				'retry-after': String(options.retryAfterSeconds),
				'cache-control': 'no-store',
			},
		},
	)
}

/**
 * Enforces the rate limit for `request` against the native Cloudflare `RateLimit`
 * binding in `env`. Returns a 429 `Response` when limited, or `null` when allowed.
 *
 * Fails open ONLY when the binding is absent on `env` (e.g. self-host without
 * `ratelimits`) or when `HARE_RL_ENABLED="false"`.
 */
export async function enforceRateLimit(options: {
	request: Request
	env: RateLimitEnv
	bucket?: RateLimitBucket
	userId?: string | null
	resourceId?: string | null
}): Promise<Response | null> {
	const bucket = options.bucket ?? classifyRateLimitBucket(options.request)
	if (!bucket) return null
	if (!isRateLimitEnabled(options.env)) return null

	const spec = RATE_LIMIT_BUCKETS[bucket]
	const binding = options.env[spec.binding]
	if (!binding || typeof binding.limit !== 'function') return null

	let checked = checkedKeysByRequest.get(options.request)
	if (!checked) {
		checked = new Set<string>()
		checkedKeysByRequest.set(options.request, checked)
	}

	const keys = deriveRateLimitKeys({
		bucket,
		request: options.request,
		userId: options.userId,
		resourceId: options.resourceId,
	})

	for (const key of keys) {
		if (checked.has(key)) continue
		const outcome = await binding.limit({ key })
		checked.add(key)
		if (!outcome.success) {
			return rateLimitedResponse({
				retryAfterSeconds: resolveRetryAfterSeconds({ env: options.env, bucket }),
			})
		}
	}

	return null
}
