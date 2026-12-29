// Agent operations: list, new-agent options, and create.
import { type Db, ensureFreshCatalog, offeredModels, suspend } from '@hare/data'
import { agents, agentVersions } from '@hare/data/schema'
import { apiV1Agents, byokModelProblem } from '@hare/definition'
import { fetchCatalog } from '@hare/kit'
import { offeredTemplates, resolve, TEMPLATE_KINDS, templateKindOf } from '@hare/templates'
import { and, desc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { byokProvidersForOrg, ByokModelOptionOutput, byokOptions } from './byok-models'
import { defineOperation, type OperationDeps, OperationError } from './operation'
import { AGENT_ADMIN_ROLES, AgentIdInput, CreateAgentInput } from './schemas'

export const CreateAgentOutput = z.object({ id: z.string() })

export const NewAgentOptionsOutput = z.object({
	templates: z.array(
		z.object({
			id: z.string(),
			kind: z.enum(TEMPLATE_KINDS).default('agent'),
			title: z.string(),
			description: z.string(),
			category: z.string(),
			modelId: z.string().nullable(),
			recommendedModel: z.string().nullable().optional(),
			toolsAllowlist: z.array(z.string()).optional(),
			defaultMaxConcurrent: z.number().int().optional(),
			suggestedSubagents: z.array(z.string()).optional(),
		}),
	),
	models: z.array(
		z.object({
			id: z.string(),
			label: z.string(),
			price: z.object({
				input: z.number(),
				output: z.number(),
				cachedInput: z.number().optional(),
			}),
			contextWindow: z.number().nullable(),
		}),
	),
	/** Chat models that run on the organization's own provider keys. */
	byokModels: z.array(ByokModelOptionOutput),
})

const EmptyInput = z.void().or(z.undefined())

/** Serves the stored catalog, refreshing it from Workers AI inline when empty or in the background when stale. */
export async function ensureCatalogFresh(deps: Pick<OperationDeps, 'db' | 'ai' | 'background'>) {
	if (!deps.ai) return
	const ai = deps.ai
	await ensureFreshCatalog(deps.db, () => fetchCatalog(ai), { background: deps.background })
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
	return rows.map(({ definition, createdAt, ...row }) => ({
		...row,
		createdAt: createdAt.toISOString(),
		modelId: (definition as { model?: { id?: string } } | null)?.model?.id ?? null,
		timezone: (definition as { timezone?: string } | null)?.timezone ?? 'UTC',
	}))
}

export const listAgentsOp = defineOperation({
	name: 'listAgents',
	summary: 'List agents in an organization',
	permission: { kind: 'org' },
	mutates: false,
	http: { method: 'GET', path: '/orgs/:orgId/agents' },
	input: EmptyInput,
	output: apiV1Agents,
	run: async (ctx) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		return { role: org.role, agents: await listAgentsIn(ctx.db, org.id) }
	},
})

export const newAgentOptionsOp = defineOperation({
	name: 'newAgentOptions',
	summary: 'List offered templates and priced chat models for creating an agent',
	permission: { kind: 'org' },
	mutates: false,
	http: { method: 'GET', path: '/orgs/:orgId/agents/options' },
	input: EmptyInput,
	output: NewAgentOptionsOutput,
	run: async (ctx) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const [models, { activeProviders }] = await Promise.all([
			ensureCatalogFresh(ctx).then(() => offeredModels(ctx.db, 'chat')),
			byokProvidersForOrg(ctx.db, org.id),
		])
		return {
			templates: offeredTemplates(ctx.live).map((t) => ({
				id: t.id,
				kind: templateKindOf(t),
				title: t.title,
				description: t.description,
				category: t.category,
				modelId: t.definition.model?.id ?? null,
				recommendedModel: t.recommendedModel ?? null,
				...(t.toolsAllowlist ? { toolsAllowlist: [...t.toolsAllowlist] } : {}),
				...(t.defaultMaxConcurrent !== undefined
					? { defaultMaxConcurrent: t.defaultMaxConcurrent }
					: {}),
				...(t.suggestedSubagents ? { suggestedSubagents: [...t.suggestedSubagents] } : {}),
			})),
			models: models.map((m) => ({
				id: m.id,
				label: m.label,
				price: m.price as { input: number; output: number; cachedInput?: number },
				contextWindow: m.contextWindow,
			})),
			byokModels: byokOptions(activeProviders).chat,
		}
	},
})

export const createAgentOp = defineOperation({
	name: 'createAgent',
	summary: 'Create an agent and its first version from an offered template',
	permission: { kind: 'org', roles: AGENT_ADMIN_ROLES },
	mutates: true,
	http: { method: 'POST', path: '/orgs/:orgId/agents' },
	input: CreateAgentInput,
	output: CreateAgentOutput,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const template = offeredTemplates(ctx.live, { kind: 'all' }).find(
			(t) => t.id === input.templateId,
		)
		if (!template) throw new OperationError('BAD_REQUEST', 'That template is not offered.')
		await ensureCatalogFresh(ctx)
		const models = await offeredModels(ctx.db, 'chat')
		if (!models.some((m) => m.id === input.modelId)) {
			const problem = byokModelProblem({
				kind: 'chat',
				modelId: input.modelId,
				...(await byokProvidersForOrg(ctx.db, org.id)),
			})
			if (problem) throw new OperationError('BAD_REQUEST', problem)
		}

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
				organizationId: org.id,
				name: input.name,
				templateId: template.id,
				templateVersion: template.version,
				activeVersionId: versionId,
				createdBy: ctx.principal.user.id,
			}),
			ctx.db.insert(agentVersions).values({
				id: versionId,
				agentId,
				number: 1,
				definition,
				createdBy: ctx.principal.user.id,
			}),
		])
		return { id: agentId }
	},
})

export const SetAgentPausedBody = z.object({ paused: z.boolean() })
export const SetAgentPausedOutput = z.object({ paused: z.boolean() })

export const setAgentPausedOp = defineOperation({
	name: 'setAgentPaused',
	summary: 'Pause an agent, so that nothing can start a turn on it, or resume it',
	permission: { kind: 'org', roles: AGENT_ADMIN_ROLES },
	mutates: true,
	http: { method: 'PUT', path: '/orgs/:orgId/agents/:agentId/paused' },
	input: SetAgentPausedBody.extend(AgentIdInput.shape),
	output: SetAgentPausedOutput,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const [agent] = await ctx.db
			.select({ id: agents.id })
			.from(agents)
			.where(and(eq(agents.id, input.agentId), eq(agents.organizationId, org.id)))
			.limit(1)
		if (!agent) throw new OperationError('NOT_FOUND', 'Agent not found.')
		await suspend(ctx.db, { agentId: agent.id, suspended: input.paused })
		return { paused: input.paused }
	},
})
