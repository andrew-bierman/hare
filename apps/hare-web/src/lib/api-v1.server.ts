// hare-web's `/api/v1`: the JSON API native clients call (S0, plan §6b). The credential is an OAuth access
// token from the oauthProvider flow (client `hare-apple`), sent as `Authorization: Bearer`. It is a JWT the
// jwt plugin signed with `aud` = apiAudience, verified here against the `jwks` table (no HTTP hop). Browser
// sessions are not accepted: the web app uses server functions. Response shapes live in @hare/definition
// (`apiV1*`) and are published as JSON Schema.
import { type Db, type ModelKind, offeredModels } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import { readJwks } from '@hare/data/connect'
import { buildSettingsSpec, type CatalogModel, PUBLISHED_SCHEMAS } from '@hare/definition'
import type { ModelSearch } from '@hare/kit'
import { APIError } from 'better-auth/api'
import { and, asc, eq } from 'drizzle-orm'
import { createLocalJWKSet, jwtVerify } from 'jose'
import { AGENT_ADMIN_ROLES } from './agent-schema'
import { readAgentDefinition, saveAgentVersion } from './agent-settings.server'
import { listAgentsIn } from './agents.server'
import { type Auth, apiAudience } from './auth'
import type { OrgRole } from './auth-guards'
import { ensureCatalogFresh } from './catalog.server'
import { signConnectToken } from './connect-token'

const CATALOG_KINDS = new Set<ModelKind>(['chat', 'tts', 'stt'])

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
}

const unauthorized = (message: string) => new APIError('UNAUTHORIZED', { message })

/** The bearer's user, or 401 for a missing, malformed, expired, foreign or banned-user token. */
export async function requireBearer(ctx: ApiCtx & { request: Request }) {
	const token = /^Bearer\s+(\S+)$/i.exec(ctx.request.headers.get('authorization') ?? '')?.[1]
	if (!token) throw unauthorized('Send an access token as `Authorization: Bearer`.')
	const authContext = await ctx.auth.$context
	const baseURL = authContext.options.baseURL
	if (typeof baseURL !== 'string') throw new APIError('INTERNAL_SERVER_ERROR')
	let userId: string | undefined
	try {
		const { payload } = await jwtVerify(token, createLocalJWKSet(await readJwks(ctx.db)), {
			issuer: authContext.baseURL,
			audience: apiAudience(baseURL),
			algorithms: ['EdDSA'],
		})
		userId = payload.sub
	} catch {
		throw unauthorized('The access token is invalid or expired.')
	}
	const [row] = userId ? await ctx.db.select().from(user).where(eq(user.id, userId)).limit(1) : []
	if (!row || row.banned) throw unauthorized('The access token is invalid or expired.')
	return row
}

/** The bearer's membership in `orgId`, or 403. */
async function requireApiMember(
	ctx: ApiCtx & { request: Request; orgId: string; roles?: OrgRole[] },
) {
	const caller = await requireBearer(ctx)
	const [row] = await ctx.db
		.select({ role: member.role })
		.from(member)
		.where(and(eq(member.userId, caller.id), eq(member.organizationId, ctx.orgId)))
		.limit(1)
	if (!row) throw new APIError('FORBIDDEN', { message: 'Not a member of this organization.' })
	const role = row.role as OrgRole
	if (ctx.roles && !ctx.roles.includes(role))
		throw new APIError('FORBIDDEN', { message: 'Your role cannot do this.' })
	return { user: caller, role }
}

async function me(ctx: ApiCtx & { request: Request }) {
	const caller = await requireBearer(ctx)
	const orgs = await ctx.db
		.select({
			id: organization.id,
			name: organization.name,
			slug: organization.slug,
			role: member.role,
		})
		.from(member)
		.innerJoin(organization, eq(organization.id, member.organizationId))
		.where(eq(member.userId, caller.id))
		.orderBy(asc(member.createdAt))
	return {
		user: { id: caller.id, name: caller.name, email: caller.email, image: caller.image ?? null },
		orgs,
	}
}

type Route = {
	method: 'GET' | 'POST'
	pattern: RegExp
	run: (ctx: ApiCtx & { request: Request }, params: string[]) => Promise<unknown>
}

const ROUTES: Route[] = [
	{ method: 'GET', pattern: /^\/me$/, run: (ctx) => me(ctx) },
	{
		method: 'GET',
		pattern: /^\/orgs\/([^/]+)\/agents$/,
		run: async (ctx, [orgId]) => {
			const { role } = await requireApiMember({ ...ctx, orgId })
			const agents = await listAgentsIn(ctx.db, orgId)
			return { role, agents: agents.map((a) => ({ ...a, createdAt: a.createdAt.toISOString() })) }
		},
	},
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
		method: 'GET',
		pattern: /^\/orgs\/([^/]+)\/agents\/([^/]+)\/definition$/,
		run: async (ctx, [orgId, agentId]) => {
			const { role } = await requireApiMember({ ...ctx, orgId })
			return readAgentDefinition({ db: ctx.db, organizationId: orgId, agentId, role })
		},
	},
	{
		method: 'GET',
		pattern: /^\/orgs\/([^/]+)\/agents\/([^/]+)\/settings-spec$/,
		run: async (ctx, [orgId, agentId]) => {
			const { role } = await requireApiMember({ ...ctx, orgId })
			const { agent, canEdit, definition, sent } = await readAgentDefinition({
				db: ctx.db,
				organizationId: orgId,
				agentId,
				role,
			})
			await ensureCatalogFresh(ctx.db, ctx.ai)
			const [chat, tts, stt] = await Promise.all(
				(['chat', 'tts', 'stt'] as const).map((kind) => offeredModels(ctx.db, kind)),
			)
			const catalog = {
				chat: chat.map(toCatalogModel),
				tts: tts.map(toCatalogModel),
				stt: stt.map(toCatalogModel),
			}
			return { agent, canEdit, spec: buildSettingsSpec({ definition, canEdit, sent, catalog }) }
		},
	},
	{
		method: 'POST',
		pattern: /^\/orgs\/([^/]+)\/agents\/([^/]+)\/versions$/,
		run: async (ctx, [orgId, agentId]) => {
			const { user: caller } = await requireApiMember({ ...ctx, orgId, roles: AGENT_ADMIN_ROLES })
			let body: unknown
			try {
				body = await ctx.request.json()
			} catch {
				throw new APIError('BAD_REQUEST', { message: 'Expected a JSON body.' })
			}
			const definition =
				body && typeof body === 'object' && 'definition' in body
					? (body as { definition: unknown }).definition
					: undefined
			return saveAgentVersion({
				db: ctx.db,
				ai: ctx.ai,
				organizationId: orgId,
				agentId,
				userId: caller.id,
				definition,
				hareHost: new URL(ctx.request.url).hostname,
			})
		},
	},
	{
		method: 'POST',
		pattern: /^\/orgs\/([^/]+)\/agents\/([^/]+)\/connect-token$/,
		run: async (ctx, [orgId, agentId]) => {
			const { user: caller } = await requireApiMember({ ...ctx, orgId })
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
	try {
		const body = await hit.route.run(ctx, params)
		return Response.json(body, { headers: { 'cache-control': 'no-store' } })
	} catch (error) {
		if (error instanceof APIError) {
			const status = typeof error.status === 'string' ? error.status : 'ERROR'
			return errorResponse(error.statusCode, status, error.body?.message ?? status)
		}
		console.error('api/v1', error)
		return errorResponse(500, 'INTERNAL_SERVER_ERROR', 'Something went wrong.')
	}
}
