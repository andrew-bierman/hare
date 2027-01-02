// hare-web's `/api/v1`: the JSON API native clients call (S0, plan §6b). The credential is an OAuth access
// token from the oauthProvider flow (client `hare-apple`), sent as `Authorization: Bearer`. It is a JWT the
// jwt plugin signed with `aud` = apiAudience, verified here against the `jwks` table (no HTTP hop). Browser
// sessions are not accepted: the web app uses server functions. Response shapes live in @hare/definition
// (`apiV1*`) and are published as JSON Schema.

import {
	type Db,
	describeError,
	isTransientDbError,
	type ModelKind,
	offeredModels,
	retryTransient,
	lookingForDeletion,
} from '@hare/data'
import { member, user } from '@hare/data/auth-schema'
import { readJwks } from '@hare/data/connect'
import { accountDeletions } from '@hare/data/schema'
import { type CatalogModel, PUBLISHED_SCHEMAS } from '@hare/definition'
import {
	ACCOUNT_CLOSING_MESSAGE,
	enforceRateLimit,
	type HareMode,
	type ModelSearch,
	type RateLimitEnv,
} from '@hare/kit'
import { APIError } from 'better-auth/api'
import { and, eq } from 'drizzle-orm'
import { createLocalJWKSet, errors, jwtVerify } from 'jose'
import { type Auth, apiAudience, NATIVE_CLIENT } from './auth'
import type { OrgRole } from './auth-guards'
import { ensureCatalogFresh } from './catalog.server'
import { signConnectToken } from './connect-token'

const CATALOG_KINDS = new Set<ModelKind>(['chat', 'tts', 'stt'])

/** In-isolate TTL for the Better Auth public JWKS resolver on `/api/v1` bearer checks. */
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
const jwksInFlight = new WeakMap<object, Promise<JwksKeyResolver>>()

function dbCacheKey(db: Db): object {
	return (db as { $client?: object }).$client ?? db
}

/** Clears the cached `/api/v1` JWKS verifier for a D1 client/Drizzle instance (used in tests). */
export function clearApiV1JwksCache(db: Db) {
	const key = dbCacheKey(db)
	jwksCache.delete(key)
	jwksInFlight.delete(key)
}

async function resolveJwksVerifier(
	db: Db,
	options: { forceRefresh?: boolean } = {},
): Promise<{ resolver: JwksKeyResolver; fromCache: boolean }> {
	const key = dbCacheKey(db)
	const now = Date.now()
	const cached = jwksCache.get(key)
	if (!options.forceRefresh && cached && now < cached.expiresAt) {
		return { resolver: cached.resolver, fromCache: true }
	}
	if (options.forceRefresh && cached && now < cached.unmatchedCooldownUntil) {
		return { resolver: cached.resolver, fromCache: false }
	}
	const existing = jwksInFlight.get(key)
	if (existing) {
		return { resolver: await existing, fromCache: false }
	}
	const loadPromise = readJwks(db)
		.then((jwksData) => {
			const resolver = createLocalJWKSet(jwksData)
			jwksCache.set(key, {
				resolver,
				expiresAt: Date.now() + JWKS_CACHE_TTL_MS,
				unmatchedCooldownUntil: 0,
			})
			return resolver
		})
		.finally(() => {
			jwksInFlight.delete(key)
		})
	jwksInFlight.set(key, loadPromise)
	return { resolver: await loadPromise, fromCache: false }
}

function toCatalogModel(m: Awaited<ReturnType<typeof offeredModels>>[number]): CatalogModel {
	return {
		id: m.id,
		label: m.label,
		price: m.price as Record<string, number>,
		contextWindow: m.contextWindow,
		efforts: m.efforts ?? [],
		voices: m.voices ?? [],
		deprecationDate: m.deprecationDate,
	}
}

export interface ApiCtx {
	auth: Auth
	db: Db
	ai?: ModelSearch
	mode?: HareMode
	rateLimitEnv?: RateLimitEnv
}

const unauthorized = (message: string) => new APIError('UNAUTHORIZED', { message })

async function verifyNativeBearerSubject(ctx: ApiCtx & { request: Request }): Promise<string> {
	const token = /^Bearer\s+(\S+)$/i.exec(ctx.request.headers.get('authorization') ?? '')?.[1]
	if (!token) throw unauthorized('Send an access token as `Authorization: Bearer`.')
	const authContext = await ctx.auth.$context
	const baseURL = authContext.options.baseURL
	if (typeof baseURL !== 'string') throw new APIError('INTERNAL_SERVER_ERROR')
	const verifyOptions = {
		issuer: authContext.baseURL,
		audience: apiAudience(baseURL),
		algorithms: ['EdDSA'],
	}
	let userId: string | undefined
	let azp: string | undefined
	let hasMcpScope: boolean
	let hasOrgBinding: boolean
	try {
		const { resolver, fromCache } = await resolveJwksVerifier(ctx.db)
		let payload: Awaited<ReturnType<typeof jwtVerify>>['payload']
		try {
			;({ payload } = await jwtVerify(token, resolver, verifyOptions))
		} catch (error) {
			if (fromCache && error instanceof errors.JWKSNoMatchingKey) {
				const refreshed = await resolveJwksVerifier(ctx.db, { forceRefresh: true })
				try {
					;({ payload } = await jwtVerify(token, refreshed.resolver, verifyOptions))
				} catch (retryError) {
					if (retryError instanceof errors.JWKSNoMatchingKey) {
						const entry = jwksCache.get(dbCacheKey(ctx.db))
						if (entry) entry.unmatchedCooldownUntil = Date.now() + JWKS_UNMATCHED_COOLDOWN_MS
					}
					throw retryError
				}
			} else {
				throw error
			}
		}
		userId = payload.sub
		azp = typeof payload.azp === 'string' ? payload.azp : undefined
		const scopes = (typeof payload.scope === 'string' ? payload.scope : '')
			.split(/\s+/)
			.filter(Boolean)
		hasMcpScope = scopes.some((s) => s.startsWith('hare:'))
		hasOrgBinding = typeof payload.org_id === 'string' && payload.org_id.length > 0
	} catch {
		throw unauthorized('The access token is invalid or expired.')
	}
	if (!userId || azp !== NATIVE_CLIENT.clientId || hasMcpScope || hasOrgBinding) {
		throw unauthorized('The access token is invalid or expired.')
	}
	return userId
}

/** The bearer's user, or 401 for a missing, malformed, expired, foreign or banned-user token. */
export async function requireBearer(ctx: ApiCtx & { request: Request }) {
	const userId = await verifyNativeBearerSubject(ctx)
	const [row] = await lookingForDeletion(
		() =>
			retryTransient(() =>
				ctx.db
					.select({ user, closing: accountDeletions.userId })
					.from(user)
					.leftJoin(accountDeletions, eq(accountDeletions.userId, user.id))
					.where(eq(user.id, userId))
					.limit(1),
			),
		async () =>
			(await ctx.db.select().from(user).where(eq(user.id, userId)).limit(1)).map((found) => ({
				user: found,
				closing: null,
			})),
	)
	if (row?.closing) throw unauthorized(ACCOUNT_CLOSING_MESSAGE)
	if (!row || row.user.banned) throw unauthorized('The access token is invalid or expired.')
	return row.user
}

/** The bearer's membership in `orgId`, or 403 (single `user LEFT JOIN member` D1 query). */
async function requireApiMember(
	ctx: ApiCtx & { request: Request; orgId: string; roles?: OrgRole[] },
) {
	const userId = await verifyNativeBearerSubject(ctx)
	const membership = and(eq(member.userId, user.id), eq(member.organizationId, ctx.orgId))
	const [row] = await lookingForDeletion(
		() =>
			retryTransient(() =>
				ctx.db
					.select({ user, role: member.role, closing: accountDeletions.userId })
					.from(user)
					.leftJoin(member, membership)
					.leftJoin(accountDeletions, eq(accountDeletions.userId, user.id))
					.where(eq(user.id, userId))
					.limit(1),
			),
		async () =>
			(
				await ctx.db
					.select({ user, role: member.role })
					.from(user)
					.leftJoin(member, membership)
					.where(eq(user.id, userId))
					.limit(1)
			).map((found) => ({ ...found, closing: null })),
	)
	if (row?.closing) throw unauthorized(ACCOUNT_CLOSING_MESSAGE)
	if (!row || row.user.banned) throw unauthorized('The access token is invalid or expired.')
	if (!row.role) throw new APIError('FORBIDDEN', { message: 'Not a member of this organization.' })
	const role = row.role as OrgRole
	if (ctx.roles && !ctx.roles.includes(role))
		throw new APIError('FORBIDDEN', { message: 'Your role cannot do this.' })
	return { user: row.user, role }
}

type Route = {
	method: 'GET' | 'POST'
	pattern: RegExp
	run: (ctx: ApiCtx & { request: Request }, params: string[]) => Promise<unknown>
}

const ROUTES: Route[] = [
	{
		method: 'GET',
		pattern: /^\/catalog\/([^/]+)$/,
		run: async (ctx, [kind]) => {
			await requireBearer(ctx)
			if (!CATALOG_KINDS.has(kind as ModelKind))
				throw new APIError('NOT_FOUND', { message: 'No such catalog kind.' })
			await ensureCatalogFresh(ctx.db, ctx.ai)
			const models = await offeredModels(ctx.db, kind as ModelKind)
			return {
				kind: kind as ModelKind,
				models: models.map(toCatalogModel),
			}
		},
	},
	{
		method: 'POST',
		pattern: /^\/orgs\/([^/]+)\/agents\/([^/]+)\/connect-token$/,
		run: async (ctx, [orgId, agentId]) => {
			const { user: caller } = await requireApiMember({ ...ctx, orgId })
			if (ctx.rateLimitEnv) {
				const limited = await enforceRateLimit({
					request: ctx.request,
					env: ctx.rateLimitEnv,
					bucket: 'connect_token',
					userId: caller.id,
				})
				if (limited) return limited
			}
			return signConnectToken({ ...ctx, userId: caller.id, organizationId: orgId, agentId })
		},
	},
	{
		// The published contract, public like any schema.
		method: 'GET',
		pattern: /^\/schemas\/([^/]+)$/,
		run: async (_ctx, [name]) => {
			const build = PUBLISHED_SCHEMAS[name as keyof typeof PUBLISHED_SCHEMAS]
			if (!build) throw new APIError('NOT_FOUND', { message: 'No such schema.' })
			return build()
		},
	},
]

const errorResponse = (status: number, error: string, message: string) =>
	Response.json({ error, message }, { status, headers: { 'cache-control': 'no-store' } })

/** Routes one `/api/v1/*` request. Errors come back as `{ error, message }` (apiV1Error). */
export async function handleApiV1(ctx: ApiCtx & { request: Request }) {
	const path = new URL(ctx.request.url).pathname.replace(/^\/api\/v1/, '')
	const matches = ROUTES.map((route) => ({ route, match: route.pattern.exec(path) })).filter(
		(m) => m.match,
	)
	if (matches.length === 0) return errorResponse(404, 'NOT_FOUND', 'No such route.')
	const hit = matches.find((m) => m.route.method === ctx.request.method)
	if (!hit?.match) return errorResponse(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.')
	let params: string[]
	try {
		params = hit.match.slice(1).map(decodeURIComponent)
	} catch {
		return errorResponse(400, 'BAD_REQUEST', 'Malformed path.')
	}
	if (ctx.rateLimitEnv) {
		const ipLimited = await enforceRateLimit({ request: ctx.request, env: ctx.rateLimitEnv })
		if (ipLimited) return ipLimited
	}
	try {
		const body = await hit.route.run(ctx, params)
		if (body instanceof Response) return body
		return Response.json(body, { headers: { 'cache-control': 'no-store' } })
	} catch (error) {
		if (error instanceof APIError) {
			const status = typeof error.status === 'string' ? error.status : 'ERROR'
			return errorResponse(error.statusCode, status, error.body?.message ?? status)
		}
		console.error('api/v1', path, JSON.stringify(describeError(error)))
		if (isTransientDbError(error)) {
			const response = errorResponse(
				503,
				'SERVICE_UNAVAILABLE',
				'Hare is briefly unavailable. Try again in a moment.',
			)
			response.headers.set('retry-after', '1')
			return response
		}
		console.error('api/v1', error)
		return errorResponse(500, 'INTERNAL_SERVER_ERROR', 'Something went wrong.')
	}
}
