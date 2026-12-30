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

export type RateLimitBucket =
	'auth' | 'oauth' | 'mcp' | 'api_write' | 'connect_token' | 'webhook' | 'email_send'

export type RateLimitBindingName =
	| 'RL_AUTH'
	| 'RL_OAUTH'
	| 'RL_MCP'
	| 'RL_API_WRITE'
	| 'RL_CONNECT_TOKEN'
	| 'RL_WEBHOOK'
	| 'RL_EMAIL_SEND'

export type RateLimitRetryAfterEnvVar =
	| 'HARE_RL_AUTH_RETRY_AFTER'
	| 'HARE_RL_OAUTH_RETRY_AFTER'
	| 'HARE_RL_MCP_RETRY_AFTER'
	| 'HARE_RL_API_WRITE_RETRY_AFTER'
	| 'HARE_RL_CONNECT_TOKEN_RETRY_AFTER'
	| 'HARE_RL_WEBHOOK_RETRY_AFTER'
	| 'HARE_RL_EMAIL_SEND_RETRY_AFTER'

/** Minimal shape of Cloudflare's `RateLimit` binding (`env.RL_*`). */
export interface RateLimitBinding {
	limit(options: { key: string }): Promise<{ success: boolean }>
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
 * defaults here mirror `ratelimits` in `apps/web/wrangler.jsonc` and
 * `apps/agents/wrangler.jsonc`.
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
	// Keyed on the recipient, not the IP: caps the mail one address can be sent (sign-in links, invites).
	email_send: {
		bucket: 'email_send',
		binding: 'RL_EMAIL_SEND',
		namespaceId: '2007',
		defaultLimit: 3,
		defaultPeriodSeconds: 60,
		retryAfterEnvVar: 'HARE_RL_EMAIL_SEND_RETRY_AFTER',
	},
}

export const RATE_LIMIT_MESSAGE = 'Rate limit exceeded. Please try again later.'

const MAX_IP_LENGTH = 64
const MAX_RETRY_AFTER_SECONDS = 86_400
const POSITIVE_INT_RE = /^\d+$/
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const CONNECT_TOKEN_PATH =
	/^\/api\/v1\/(?:agents\/[^/]+|orgs\/[^/]+\/agents\/[^/]+)\/connect-token$/
const AUTH_GET_PREFIXES = ['/api/auth/sign-in', '/api/auth/sign-up', '/api/auth/callback']

/** Tracks keys already checked for a given `Request` so edge + route checks never double-count. */
const checkedKeysByRequest = new WeakMap<Request, Set<string>>()

function parsePositiveInt(raw: string | undefined): number | null {
	if (!raw) return null
	const trimmed = raw.trim()
	if (!POSITIVE_INT_RE.test(trimmed)) return null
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
 * Extracts the client IP from Cloudflare's edge-set `CF-Connecting-IP` header.
 * Never trusts spoofable headers (`X-Forwarded-For`, `X-Real-IP`). Falls back to
 * `"unknown"` when absent (local dev / tests) so missing headers share a bucket.
 */
export function extractClientIp(request: Request): string {
	const raw = request.headers.get('cf-connecting-ip')?.trim()
	if (!raw) return 'unknown'
	let start = 0
	let end = raw.length
	if (raw.charCodeAt(0) === 91) start = 1
	if (end > start && raw.charCodeAt(end - 1) === 93) end -= 1
	const stripped = start === 0 && end === raw.length ? raw : raw.slice(start, end)
	if (!stripped) return 'unknown'
	return (
		stripped.length > MAX_IP_LENGTH ? stripped.slice(0, MAX_IP_LENGTH) : stripped
	).toLowerCase()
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

	if (pathname.startsWith('/api/')) {
		if (pathname.startsWith('/api/auth/')) {
			if (pathname.startsWith('/api/auth/oauth2/')) {
				return 'oauth'
			}
			if (method !== 'GET' && method !== 'HEAD') return 'auth'
			for (const prefix of AUTH_GET_PREFIXES) {
				if (pathname === prefix || pathname.startsWith(`${prefix}/`)) return 'auth'
			}
			return null
		}
		if (pathname.startsWith('/api/v1/')) {
			if (
				method === 'POST' &&
				pathname.endsWith('/connect-token') &&
				CONNECT_TOKEN_PATH.test(pathname)
			) {
				return 'connect_token'
			}
			if (WRITE_METHODS.has(method)) {
				return 'api_write'
			}
		}
		return null
	}

	if (pathname === '/mcp' || pathname.startsWith('/mcp/')) {
		return 'mcp'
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
	if (!isRateLimitEnabled(options.env)) return null
	const bucket = options.bucket ?? classifyRateLimitBucket(options.request)
	if (!bucket) return null

	const spec = RATE_LIMIT_BUCKETS[bucket]
	const binding = options.env[spec.binding]
	if (!binding || typeof binding.limit !== 'function') return null

	let checked = checkedKeysByRequest.get(options.request)
	if (!checked) {
		checked = new Set<string>()
		checkedKeysByRequest.set(options.request, checked)
	}

	const checkKey = async (key: string): Promise<Response | null> => {
		if (checked.has(key)) return null
		const outcome = await binding.limit({ key })
		checked.add(key)
		if (!outcome.success) {
			return rateLimitedResponse({
				retryAfterSeconds: resolveRetryAfterSeconds({ env: options.env, bucket }),
			})
		}
		return null
	}

	const ipBlocked = await checkKey(`ip:${bucket}:${extractClientIp(options.request)}`)
	if (ipBlocked) return ipBlocked

	const userId = options.userId?.trim()
	if (userId) {
		const userBlocked = await checkKey(`user:${bucket}:${userId}`)
		if (userBlocked) return userBlocked
	}

	const resourceId = options.resourceId?.trim()
	if (resourceId) {
		const resourceBlocked = await checkKey(`resource:${bucket}:${resourceId}`)
		if (resourceBlocked) return resourceBlocked
	}

	return null
}

/**
 * Counts one use of `key` in a bucket that is not keyed on the request, such as mail to one address.
 * Returns false when the key is over its limit. Fails open like `enforceRateLimit`.
 */
export async function takeRateLimitKey(options: {
	env: RateLimitEnv
	bucket: RateLimitBucket
	key: string
}): Promise<boolean> {
	if (!isRateLimitActive(options)) return true
	const binding = options.env[RATE_LIMIT_BUCKETS[options.bucket].binding]
	if (!binding) return true
	return (await binding.limit({ key: `${options.bucket}:${options.key}` })).success
}
