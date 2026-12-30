// Who may reach an agent instance. Every routed request carries a connect token from hare-web;
// the route guard shape follows Tern `src/server.ts` authorize().
import { createDb } from '@hare/data'
import {
	CONNECT_AUDIENCE,
	CONNECT_CLASSES,
	CONNECT_TOKEN_PARAM,
	type ConnectClaims,
	readJwks,
} from '@hare/data/connect'
import { createLocalJWKSet, errors, jwtVerify } from 'jose'

/** Identity headers the DO trusts. Any client-sent `x-hare-*` header is dropped first. */
const USER_HEADER = 'x-hare-user'
const ORG_HEADER = 'x-hare-org'
const AGENT_HEADER = 'x-hare-agent'

/** In-isolate TTL for the Better Auth public JWKS resolver. */
const JWKS_CACHE_TTL_MS = 5 * 60 * 1_000
/** Minimum interval between forced D1 refreshes triggered by unknown `kid` tokens. */
const JWKS_UNMATCHED_COOLDOWN_MS = 10_000

type JwksKeyResolver = ReturnType<typeof createLocalJWKSet>

interface CachedJwksEntry {
	resolver: JwksKeyResolver
	expiresAt: number
	unmatchedCooldownUntil: number
}

const jwksCache = new WeakMap<D1Database, CachedJwksEntry>()

/** Clears the cached JWKS verifier for a D1 binding (primarily for tests). */
export function clearAuthorizeJwksCache(db: D1Database) {
	jwksCache.delete(db)
}

async function resolveJwksVerifier(
	db: D1Database,
	options: { forceRefresh?: boolean } = {},
): Promise<{ resolver: JwksKeyResolver; fromCache: boolean }> {
	const now = Date.now()
	const cached = jwksCache.get(db)
	if (!options.forceRefresh && cached && now < cached.expiresAt) {
		return { resolver: cached.resolver, fromCache: true }
	}
	if (options.forceRefresh && cached && now < cached.unmatchedCooldownUntil) {
		return { resolver: cached.resolver, fromCache: false }
	}
	// Only the settled keys are shared: a Workers request must not await another request's D1 read,
	// which never resolves if that request is cancelled.
	const resolver = createLocalJWKSet(await readJwks(createDb(db)))
	jwksCache.set(db, {
		resolver,
		expiresAt: Date.now() + JWKS_CACHE_TTL_MS,
		unmatchedCooldownUntil: 0,
	})
	return { resolver, fromCache: false }
}

const CLASS_TO_SEGMENT = new Map<string, string>(
	Object.entries(CONNECT_CLASSES).map(([segment, className]) => [className, segment]),
)
const VERIFY_ALGORITHMS = ['EdDSA']
const REQUIRED_CLAIMS = ['exp', 'sub', 'oid', 'aid', 'cls', 'do']

const forbidden = () => new Response('Forbidden', { status: 403 })

/** Drops every client-sent `x-hare-*` header. */
function withoutHareHeaders(request: Request) {
	const headers = new Headers(request.headers)
	let toDelete: string[] | undefined
	for (const key of headers.keys()) {
		if (key.startsWith('x-hare-')) {
			toDelete ??= []
			toDelete.push(key)
		}
	}
	if (toDelete) {
		for (const key of toDelete) headers.delete(key)
	}
	return headers
}

/**
 * The MCP OAuth callback: a provider's redirect back to `/agents/hare-chat/{name}/callback` with a `state`.
 * It is the one route without a connect token (the browser arrives from the provider, not from hare-web);
 * the SDK redeems `state` only for a sign-in this instance started, and answers anything else with an error.
 */
function isOAuthCallback(request: Request, url: URL, route: { className: string; name: string }) {
	if (request.method !== 'GET' || request.headers.get('upgrade')) return false
	if (!url.searchParams.get('state')) return false
	const cls = CLASS_TO_SEGMENT.get(route.className)
	return !!cls && url.pathname === `/agents/${cls}/${encodeURIComponent(route.name)}/callback`
}

/**
 * Verifies the connect token for a matched agent route and returns the request to forward, with
 * hare's identity headers set from the token, or a 403.
 */
export async function authorize(
	request: Request,
	route: { className: string; name: string },
	env: Env,
): Promise<Request | Response> {
	const issuer = env.HARE_WEB_ORIGIN
	if (!issuer) return forbidden()
	const mayBeOAuthCallback = request.method === 'GET' && !request.headers.get('upgrade')
	const origin = request.headers.get('origin')
	// Reject mismatched Origin before parsing the URL when the request cannot be an OAuth callback.
	if (!mayBeOAuthCallback && origin && origin !== issuer) return forbidden()
	const url = new URL(request.url)
	// No identity headers: the callback acts for whoever started the sign-in, which `state` already names.
	if (mayBeOAuthCallback && isOAuthCallback(request, url, route))
		return new Request(request, { headers: withoutHareHeaders(request) })
	// Browsers always send Origin on a WebSocket upgrade; native clients and same-origin GETs may not.
	if (origin && origin !== issuer) return forbidden()

	const token = url.searchParams.get(CONNECT_TOKEN_PARAM)
	if (!token) return forbidden()
	const verifyOptions = {
		issuer,
		audience: CONNECT_AUDIENCE,
		algorithms: VERIFY_ALGORITHMS,
		requiredClaims: REQUIRED_CLAIMS,
	}
	let claims: ConnectClaims
	try {
		const { resolver, fromCache } = await resolveJwksVerifier(env.DB)
		try {
			;({ payload: claims } = await jwtVerify<ConnectClaims>(token, resolver, verifyOptions))
		} catch (error) {
			if (fromCache && error instanceof errors.JWKSNoMatchingKey) {
				const refreshed = await resolveJwksVerifier(env.DB, { forceRefresh: true })
				try {
					;({ payload: claims } = await jwtVerify<ConnectClaims>(
						token,
						refreshed.resolver,
						verifyOptions,
					))
				} catch (retryError) {
					if (retryError instanceof errors.JWKSNoMatchingKey) {
						const entry = jwksCache.get(env.DB)
						if (entry) entry.unmatchedCooldownUntil = Date.now() + JWKS_UNMATCHED_COOLDOWN_MS
					}
					throw retryError
				}
			} else {
				throw error
			}
		}
	} catch {
		return forbidden()
	}
	if (CONNECT_CLASSES[claims.cls] !== route.className || claims.do !== route.name)
		return forbidden()

	const headers = withoutHareHeaders(request)
	headers.set(USER_HEADER, claims.sub)
	headers.set(ORG_HEADER, claims.oid)
	headers.set(AGENT_HEADER, claims.aid)
	return new Request(request, { headers })
}
