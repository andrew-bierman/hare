// Verifies Better Auth-issued bearer JWTs against the D1 `jwks` table.
// The parsed key set and `createLocalJWKSet` resolver are cached per D1 binding so requests
// don't re-read and JSON.parse the table; unknown `kid`s trigger one bounded refresh for rotation.
import type { Db } from '@hare/data'
import { readJwks } from '@hare/data/connect'
import {
	createLocalJWKSet,
	errors,
	jwtVerify,
	type JWTVerifyOptions,
	type JWTVerifyResult,
	type JWTPayload,
} from 'jose'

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

const jwksCache = new WeakMap<object, CachedJwksEntry>()

function cacheKey(db: Db): object {
	return (db as { $client?: object }).$client ?? db
}

/** Clears the cached JWKS verifier for a D1-backed client (primarily for tests). */
export function clearJwksCache(db: Db) {
	jwksCache.delete(cacheKey(db))
}

async function resolveJwksVerifier(
	db: Db,
	options: { forceRefresh?: boolean } = {},
): Promise<{ resolver: JwksKeyResolver; fromCache: boolean }> {
	const key = cacheKey(db)
	const now = Date.now()
	const cached = jwksCache.get(key)
	if (!options.forceRefresh && cached && now < cached.expiresAt) {
		return { resolver: cached.resolver, fromCache: true }
	}
	if (options.forceRefresh && cached && now < cached.unmatchedCooldownUntil) {
		return { resolver: cached.resolver, fromCache: false }
	}
	// Only settled keys are shared: a Workers request must not await another request's D1 read,
	// which never resolves if that request is cancelled.
	const jwks = await readJwks(db)
	const resolver = createLocalJWKSet(jwks)
	if (jwks.keys.length === 0) {
		jwksCache.delete(key)
		return { resolver, fromCache: false }
	}
	jwksCache.set(key, {
		resolver,
		expiresAt: Date.now() + JWKS_CACHE_TTL_MS,
		unmatchedCooldownUntil: 0,
	})
	return { resolver, fromCache: false }
}

export async function verifyHareJwt<T extends JWTPayload = JWTPayload>(
	db: Db,
	token: string,
	options: JWTVerifyOptions,
): Promise<JWTVerifyResult<T>> {
	const { resolver, fromCache } = await resolveJwksVerifier(db)
	try {
		return await jwtVerify<T>(token, resolver, options)
	} catch (error) {
		if (!fromCache || !(error instanceof errors.JWKSNoMatchingKey)) throw error
		const refreshed = await resolveJwksVerifier(db, { forceRefresh: true })
		try {
			return await jwtVerify<T>(token, refreshed.resolver, options)
		} catch (retryError) {
			if (retryError instanceof errors.JWKSNoMatchingKey) {
				const entry = jwksCache.get(cacheKey(db))
				if (entry) entry.unmatchedCooldownUntil = Date.now() + JWKS_UNMATCHED_COOLDOWN_MS
			}
			throw retryError
		}
	}
}
