// Agent operations: list, new-agent options, create, duplicate and pause.
import { type Db, ensureFreshCatalog, offeredModels, suspend } from '@hare/data'
import { agents, agentVersions } from '@hare/data/schema'
import {
	type AgentDefinition,
	AgentDefinitionV1,
	apiV1Agents,
	byokModelProblem,
} from '@hare/definition'
import { fetchCatalog } from '@hare/kit'
import { offeredTemplates, resolve, TEMPLATE_KINDS, templateKindOf } from '@hare/templates'
import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { byokProvidersForOrg, ByokModelOptionOutput } from './byok-models'
import { byokForOrg } from './live-byok-models'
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

/**
 * An org's agents, newest first; the caller has checked membership. Archived agents are listed only on
 * their own, so nothing that picks from the list (pickers, Home, the apps) offers one.
 */
export async function listAgentsIn(
	db: Db,
	organizationId: string,
	options: { archived?: boolean } = {},
) {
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
		.where(
			and(
				eq(agents.organizationId, organizationId),
				options.archived ? isNotNull(agents.archivedAt) : isNull(agents.archivedAt),
			),
		)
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

export const listArchivedAgentsOp = defineOperation({
	name: 'listArchivedAgents',
	summary: 'List the archived agents in an organization',
	permission: { kind: 'org' },
	mutates: false,
	http: { method: 'GET', path: '/orgs/:orgId/agents/archived' },
	input: EmptyInput,
	output: apiV1Agents,
	run: async (ctx) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		return { role: org.role, agents: await listAgentsIn(ctx.db, org.id, { archived: true }) }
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
		const [models, byok] = await Promise.all([
			ensureCatalogFresh(ctx).then(() => offeredModels(ctx.db, 'chat')),
			byokForOrg(ctx, org.id),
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
			byokModels: byok.models.chat,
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

const AGENT_NAME_MAX = 80
const COPY_SUFFIX = ' copy'

export const DuplicateAgentBody = z.object({
	/** The copy's name; `<source name> copy` when omitted. */
	name: z.string().trim().min(1, 'Name is required').max(AGENT_NAME_MAX).optional(),
})

/**
 * Shortens a long source name rather than the suffix, so the copy never has its source's name. The cut
 * moves back one place when it would split a surrogate pair and leave half a character.
 */
function copyName(name: string) {
	const cut = AGENT_NAME_MAX - COPY_SUFFIX.length
	const last = name.charCodeAt(cut - 1)
	const end = last >= 0xd800 && last <= 0xdbff ? cut - 1 : cut
	return `${name.slice(0, end).trimEnd()}${COPY_SUFFIX}`
}

/** A step that names its own agent means "this agent", so in the copy it must not run the source. */
function clearOwnWorkflowSteps(
	workflows: AgentDefinition['workflows'],
	ownAgentId: string,
): AgentDefinition['workflows'] {
	return workflows.map((workflow) => ({
		...workflow,
		steps: workflow.steps.map((step) => {
			if (step.type !== 'agent' || step.agentId !== ownAgentId) return step
			const { agentId: _, ...rest } = step
			return rest
		}),
	}))
}

/**
 * Copies the active definition only, with its links to other agents in the organization. Threads, memory,
 * files, skills, scheduled tasks, the webhook endpoint and MCP header secrets stay with the source.
 */
export const duplicateAgentOp = defineOperation({
	name: 'duplicateAgent',
	summary: "Copy an agent's active settings into a new agent, without its history or files",
	permission: { kind: 'org', roles: AGENT_ADMIN_ROLES },
	mutates: true,
	http: { method: 'POST', path: '/orgs/:orgId/agents/:agentId/duplicate' },
	input: DuplicateAgentBody.extend(AgentIdInput.shape),
	output: CreateAgentOutput,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const [source] = await ctx.db
			.select({
				id: agents.id,
				name: agents.name,
				templateId: agents.templateId,
				templateVersion: agents.templateVersion,
				definition: agentVersions.definition,
			})
			.from(agents)
			.leftJoin(agentVersions, eq(agentVersions.id, agents.activeVersionId))
			.where(and(eq(agents.id, input.agentId), eq(agents.organizationId, org.id)))
			.limit(1)
		if (!source) throw new OperationError('NOT_FOUND', 'Agent not found.')
		if (!source.definition) {
			throw new OperationError('NOT_FOUND', 'This agent has no active definition version.')
		}

		const name = input.name ?? copyName(source.name)
		const parsed = AgentDefinitionV1.parse(source.definition)
		const definition: AgentDefinition = {
			...parsed,
			name,
			workflows: clearOwnWorkflowSteps(parsed.workflows, source.id),
		}
		const agentId = `agent_${crypto.randomUUID()}`
		const versionId = `agv_${crypto.randomUUID()}`
		await ctx.db.batch([
			ctx.db.insert(agents).values({
				id: agentId,
				organizationId: org.id,
				name,
				templateId: source.templateId,
				templateVersion: source.templateVersion,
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

export const SetAgentArchivedBody = z.object({ archived: z.boolean() })
export const SetAgentArchivedOutput = z.object({ archived: z.boolean() })

/**
 * Archiving only marks the row: every turn, schedule, webhook and workflow reads it and is refused, as
 * for a pause, and restoring brings the agent back as it was (a paused one stays paused).
 */
export const setAgentArchivedOp = defineOperation({
	name: 'setAgentArchived',
	summary:
		'Archive an agent (hidden, nothing starts on it, everything is kept) or restore an archived one',
	permission: { kind: 'org', roles: AGENT_ADMIN_ROLES },
	mutates: true,
	http: { method: 'PUT', path: '/orgs/:orgId/agents/:agentId/archived' },
	input: SetAgentArchivedBody.extend(AgentIdInput.shape),
	output: SetAgentArchivedOutput,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const [agent] = await ctx.db
			.select({ id: agents.id, archivedAt: agents.archivedAt })
			.from(agents)
			.where(and(eq(agents.id, input.agentId), eq(agents.organizationId, org.id)))
			.limit(1)
		if (!agent) throw new OperationError('NOT_FOUND', 'Agent not found.')
		if (Boolean(agent.archivedAt) !== input.archived) {
			await ctx.db
				.update(agents)
				.set({ archivedAt: input.archived ? new Date(ctx.now?.() ?? Date.now()) : null })
				.where(eq(agents.id, agent.id))
		}
		return { archived: input.archived }
	},
})

export const DeleteAgentOutput = z.object({ deleted: z.boolean(), id: z.string() })

/**
 * Deletes an agent for real: every member's Durable Object instance is destroyed first (schedules,
 * reminders, sub-agent facets, live voice sessions and workspace files go with it), then the `agents`
 * row is removed and D1 cascades to its versions, webhook endpoint, MCP header secrets, runs and
 * skills. `ledger_entries` has no foreign key on purpose, so billing and usage history survive.
 */
export const deleteAgentOp = defineOperation({
	name: 'deleteAgent',
	summary: 'Delete an agent, its history and its running state',
	permission: { kind: 'org', roles: AGENT_ADMIN_ROLES },
	mutates: true,
	http: { method: 'DELETE', path: '/orgs/:orgId/agents/:agentId' },
	input: AgentIdInput,
	output: DeleteAgentOutput,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const [agent] = await ctx.db
			.select({ id: agents.id })
			.from(agents)
			.where(and(eq(agents.id, input.agentId), eq(agents.organizationId, org.id)))
			.limit(1)
		if (!agent) throw new OperationError('NOT_FOUND', 'Agent not found.')
		// Destroy before the row goes: a schedule or voice session that outlived the row would keep
		// spending. A failure leaves the row in place, so the delete can simply be retried.
		await ctx.destroyAgentInstances?.({ orgId: org.id, agentId: agent.id })
		await ctx.db.delete(agents).where(eq(agents.id, agent.id))
		return { deleted: true, id: agent.id }
	},
})
