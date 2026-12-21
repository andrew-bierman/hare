// Agents in the active org, server side: list, the "New agent" options, and create. They take auth,
// headers and db so tests call them directly; `agents.ts` wraps them in server functions.
import { env } from 'cloudflare:workers'
import { createDb, type Db, offeredModels } from '@hare/data'
import { agents, agentVersions } from '@hare/data/schema'
import type { Capability } from '@hare/definition'
import type { ModelSearch } from '@hare/kit'
import { offeredTemplates, resolve } from '@hare/templates'
import { getRequestHeaders } from '@tanstack/react-start/server'
import { APIError } from 'better-auth/api'
import { desc, eq } from 'drizzle-orm'
import { AGENT_ADMIN_ROLES, CreateAgentInput } from './agent-schema'
import type { Auth } from './auth'
import { getAuth, type OrgRole, requireMember } from './auth-guards'
import { ensureCatalogFresh } from './catalog.server'

export interface Ctx {
	auth: Auth
	headers: Headers
	db: Db
	ai?: ModelSearch
}

/** The active org's agents, newest first, with the chat model of each active version. */
export async function listOrgAgents(ctx: Ctx) {
	const { organizationId, member } = await requireMember(ctx)
	return { role: member.role as OrgRole, agents: await listAgentsIn(ctx.db, organizationId) }
}

/** An org's agents, newest first; the caller has checked membership. */
export async function listAgentsIn(db: Db, organizationId: string) {
	const rows = await db
		.select({
			id: agents.id,
			name: agents.name,
			templateId: agents.templateId,
			status: agents.status,
			createdAt: agents.createdAt,
			definition: agentVersions.definition,
		})
		.from(agents)
		.leftJoin(agentVersions, eq(agentVersions.id, agents.activeVersionId))
		.where(eq(agents.organizationId, organizationId))
		.orderBy(desc(agents.createdAt))
	return rows.map(({ definition, ...row }) => ({
		...row,
		modelId: (definition as { model?: { id?: string } } | null)?.model?.id ?? null,
		timezone: (definition as { timezone?: string } | null)?.timezone ?? 'UTC',
	}))
}

/** Templates whose capabilities are all live, and the priced chat models on offer. */
export async function newAgentOptions(ctx: Ctx & { live?: ReadonlySet<Capability> }) {
	await requireMember(ctx)
	await ensureCatalogFresh(ctx.db, ctx.ai)
	const models = await offeredModels(ctx.db, 'chat')
	return {
		templates: offeredTemplates(ctx.live).map((t) => ({
			id: t.id,
			title: t.title,
			description: t.description,
			category: t.category,
			modelId: t.definition.model?.id ?? null,
		})),
		models: models.map((m) => ({
			id: m.id,
			label: m.label,
			/** micro-USD per million tokens. */
			price: m.price as { input: number; output: number; cachedInput?: number },
			contextWindow: m.contextWindow,
		})),
	}
}

/**
 * Creates an agent and its first version from an offered template. Owners and admins only; refuses a
 * template that isn't offered and a model outside the priced catalog.
 */
export async function createOrgAgent(
	ctx: Ctx & { input: CreateAgentInput; live?: ReadonlySet<Capability> },
) {
	const { user, organizationId } = await requireMember({ ...ctx, roles: AGENT_ADMIN_ROLES })
	const input = CreateAgentInput.parse(ctx.input)
	const template = offeredTemplates(ctx.live).find((t) => t.id === input.templateId)
	if (!template) throw new APIError('BAD_REQUEST', { message: 'That template is not offered.' })
	await ensureCatalogFresh(ctx.db, ctx.ai)
	const models = await offeredModels(ctx.db, 'chat')
	if (!models.some((m) => m.id === input.modelId))
		throw new APIError('BAD_REQUEST', { message: 'That model is not offered.' })

	const definition = resolve(template, {
		name: input.name,
		model: { id: input.modelId },
		...(input.timezone && { timezone: input.timezone }),
	})
	const agentId = `agent_${crypto.randomUUID()}`
	const versionId = `agv_${crypto.randomUUID()}`
	await ctx.db.batch([
		ctx.db.insert(agents).values({
			id: agentId,
			organizationId,
			name: input.name,
			templateId: template.id,
			templateVersion: template.version,
			activeVersionId: versionId,
			createdBy: user.id,
		}),
		ctx.db.insert(agentVersions).values({
			id: versionId,
			agentId,
			number: 1,
			definition,
			createdBy: user.id,
		}),
	])
	return { id: agentId }
}

/** The request's auth, headers and db, inside a server function. */
export const requestCtx = (): Ctx => ({
	auth: getAuth(),
	headers: new Headers(getRequestHeaders()),
	db: createDb(env.DB),
})
