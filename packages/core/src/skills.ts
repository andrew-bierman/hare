// Core operations for managing per-agent markdown skills (`/slug`).
import {
	type AgentSkillRow,
	archiveAgentSkill,
	archiveStaleAgentSkills,
	listAgentSkills,
	saveAgentSkill,
	SkillLimitError,
	SkillValidationError,
} from '@hare/data'
import { agents } from '@hare/data/schema'
import {
	isValidSkillSlug,
	normalizeSkillSlug,
	SKILL_AUTHORS,
	SKILL_LIMITS,
	SKILL_STATUSES,
} from '@hare/kit/browser'
import { and, eq } from 'drizzle-orm'
import * as z from 'zod'
import { defineOperation, OperationError } from './operation'
import { AGENT_ADMIN_ROLES, AgentIdInput } from './schemas'

export const AgentSkillSchema = z.object({
	id: z.string(),
	agentId: z.string(),
	slug: z.string(),
	command: z.string(),
	title: z.string(),
	description: z.string(),
	body: z.string(),
	status: z.enum(SKILL_STATUSES),
	authoredBy: z.enum(SKILL_AUTHORS),
	lastUsedAt: z.string().nullable(),
	archivedAt: z.string().nullable(),
	createdAt: z.string(),
	updatedAt: z.string(),
})

export type AgentSkillDto = z.infer<typeof AgentSkillSchema>

export const ListAgentSkillsQuery = z.object({
	status: z.enum(['active', 'archived', 'all']).optional(),
})

export const ListAgentSkillsInput = AgentIdInput.extend({
	status: z.enum(['active', 'archived', 'all']).optional(),
})

export const ListAgentSkillsOutput = z.object({
	skills: z.array(AgentSkillSchema),
})

export const SaveAgentSkillBody = z.object({
	title: z.string().trim().min(1).max(SKILL_LIMITS.maxTitleChars),
	description: z.string().trim().min(1).max(SKILL_LIMITS.maxDescriptionChars),
	body: z.string().trim().min(1).max(SKILL_LIMITS.maxBodyChars),
})

export const SaveAgentSkillInput = AgentIdInput.extend({
	slug: z
		.string()
		.trim()
		.min(1)
		.max(SKILL_LIMITS.maxSlugChars + 1),
	title: z.string().trim().min(1).max(SKILL_LIMITS.maxTitleChars),
	description: z.string().trim().min(1).max(SKILL_LIMITS.maxDescriptionChars),
	body: z.string().trim().min(1).max(SKILL_LIMITS.maxBodyChars),
})

export const SaveAgentSkillOutput = z.object({
	skill: AgentSkillSchema,
	created: z.boolean(),
	reactivated: z.boolean(),
})

export const ArchiveAgentSkillInput = AgentIdInput.extend({
	slug: z
		.string()
		.trim()
		.min(1)
		.max(SKILL_LIMITS.maxSlugChars + 1),
})

export const ArchiveAgentSkillOutput = z.object({
	archived: z.boolean(),
	slug: z.string(),
})

function toSkillDto(row: AgentSkillRow): AgentSkillDto {
	return {
		id: row.id,
		agentId: row.agentId,
		slug: row.slug,
		command: `/${row.slug}`,
		title: row.title,
		description: row.description,
		body: row.body,
		status: row.status,
		authoredBy: row.authoredBy,
		lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
		archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	}
}

async function requireAgentInOrg(options: {
	db: Parameters<typeof listAgentSkills>[0]
	agentId: string
	organizationId: string
}) {
	const [agent] = await options.db
		.select({ id: agents.id, organizationId: agents.organizationId })
		.from(agents)
		.where(and(eq(agents.id, options.agentId), eq(agents.organizationId, options.organizationId)))
		.limit(1)
	if (!agent) throw new OperationError('NOT_FOUND', 'Agent not found.')
	return agent
}

export const listAgentSkillsOp = defineOperation({
	name: 'listAgentSkills',
	summary: "List an agent's saved markdown skills (invocable via /slug in chat)",
	permission: { kind: 'org' },
	mutates: false,
	http: { method: 'GET', path: '/orgs/:orgId/agents/:agentId/skills' },
	input: ListAgentSkillsInput,
	output: ListAgentSkillsOutput,
	run: async (ctx, input) => {
		const orgId = ctx.org?.id
		if (!orgId) throw new OperationError('FORBIDDEN', 'Organization required.')
		const now = ctx.now?.() ?? Date.now()
		const status = input.status ?? 'active'
		const [, { skills, staleSlugs }] = await Promise.all([
			requireAgentInOrg({ db: ctx.db, agentId: input.agentId, organizationId: orgId }),
			listAgentSkills(ctx.db, {
				agentId: input.agentId,
				status,
				now,
			}),
		])
		if (staleSlugs.length > 0) {
			const sweep = archiveStaleAgentSkills(ctx.db, now, { agentId: input.agentId })
			if (ctx.background) ctx.background(sweep)
			else await sweep
		}
		return { skills: skills.map(toSkillDto) }
	},
})

export const saveAgentSkillOp = defineOperation({
	name: 'saveAgentSkill',
	summary: "Create or update an agent's reusable /slug markdown skill",
	permission: { kind: 'org', roles: [...AGENT_ADMIN_ROLES] },
	mutates: true,
	http: { method: 'PUT', path: '/orgs/:orgId/agents/:agentId/skills/:slug' },
	input: SaveAgentSkillInput,
	output: SaveAgentSkillOutput,
	run: async (ctx, input) => {
		const orgId = ctx.org?.id
		if (!orgId) throw new OperationError('FORBIDDEN', 'Organization required.')
		const normalized = normalizeSkillSlug(input.slug)
		if (!isValidSkillSlug(normalized)) {
			throw new OperationError(
				'BAD_REQUEST',
				`Invalid skill slug "${input.slug}". Use lowercase letters, numbers, and hyphens starting with a letter (1–${SKILL_LIMITS.maxSlugChars} chars).`,
			)
		}
		await requireAgentInOrg({ db: ctx.db, agentId: input.agentId, organizationId: orgId })
		try {
			const result = await saveAgentSkill(ctx.db, {
				organizationId: orgId,
				agentId: input.agentId,
				slug: normalized,
				title: input.title,
				description: input.description,
				body: input.body,
				authoredBy: 'user',
				createdBy: ctx.principal.user.id,
				now: ctx.now?.(),
			})
			return {
				skill: toSkillDto(result.skill),
				created: result.created,
				reactivated: result.reactivated,
			}
		} catch (error) {
			if (error instanceof SkillValidationError || error instanceof SkillLimitError) {
				throw new OperationError('BAD_REQUEST', error.message)
			}
			throw error
		}
	},
})

export const archiveAgentSkillOp = defineOperation({
	name: 'archiveAgentSkill',
	summary: "Archive an agent's /slug markdown skill",
	permission: { kind: 'org', roles: [...AGENT_ADMIN_ROLES] },
	mutates: true,
	http: { method: 'DELETE', path: '/orgs/:orgId/agents/:agentId/skills/:slug' },
	input: ArchiveAgentSkillInput,
	output: ArchiveAgentSkillOutput,
	run: async (ctx, input) => {
		const orgId = ctx.org?.id
		if (!orgId) throw new OperationError('FORBIDDEN', 'Organization required.')
		const normalized = normalizeSkillSlug(input.slug)
		if (!isValidSkillSlug(normalized)) {
			throw new OperationError('BAD_REQUEST', `Invalid skill slug "${input.slug}".`)
		}
		await requireAgentInOrg({ db: ctx.db, agentId: input.agentId, organizationId: orgId })
		const { archived } = await archiveAgentSkill(ctx.db, {
			agentId: input.agentId,
			slug: normalized,
			now: ctx.now?.(),
		})
		return { archived, slug: normalized }
	},
})
