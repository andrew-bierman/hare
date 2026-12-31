// An agent's saved versions: what changed in each, and going back to one. Versions are immutable, so a
// restore saves the old definition as a new version and nothing is lost.
import type { Db } from '@hare/data'
import { user } from '@hare/data/auth-schema'
import { agents, agentVersions } from '@hare/data/schema'
import { AgentDefinitionV1, apiV1SaveVersion, changedSettings } from '@hare/definition'
import { and, desc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { defineOperation, OperationError } from './operation'
import { AGENT_ADMIN_ROLES, ListAgentVersionsInput, RestoreAgentVersionInput } from './schemas'
import { getAgentInOrg, saveAgentVersion } from './settings'

const AgentVersionSummarySchema = z.object({
	number: z.number(),
	createdAt: z.string(),
	/** The member who saved it, or whose agent did with their approval; null once their account is gone. */
	createdBy: z.string().nullable(),
	active: z.boolean(),
	/** Settings that differ from the version before; empty for the first. */
	changed: z.array(z.string()),
})
export type AgentVersionSummary = z.infer<typeof AgentVersionSummarySchema>

export const AgentVersionsOutput = z.object({ versions: z.array(AgentVersionSummarySchema) })

/** One stored version's definition, or a not-found error. The caller has checked membership. */
export async function versionDefinition(options: {
	db: Db
	organizationId: string
	agentId: string
	versionNumber: number
}) {
	const [row] = await options.db
		.select({ definition: agentVersions.definition })
		.from(agentVersions)
		.innerJoin(agents, eq(agents.id, agentVersions.agentId))
		.where(
			and(
				eq(agents.id, options.agentId),
				eq(agents.organizationId, options.organizationId),
				eq(agentVersions.number, options.versionNumber),
			),
		)
		.limit(1)
	if (!row)
		throw new OperationError('NOT_FOUND', `This agent has no version ${options.versionNumber}.`)
	return row.definition
}

export const listAgentVersionsOp = defineOperation({
	name: 'listAgentVersions',
	summary: 'List an agent saved versions, newest first, with the settings each one changed',
	permission: { kind: 'org' },
	mutates: false,
	http: { method: 'GET', path: '/orgs/:orgId/agents/:agentId/versions' },
	input: ListAgentVersionsInput,
	output: AgentVersionsOutput,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const agent = { db: ctx.db, organizationId: org.id, agentId: input.agentId }
		await getAgentInOrg(agent)
		// One more than asked for, to tell what the oldest one shown changed.
		const rows = await ctx.db
			.select({
				id: agentVersions.id,
				number: agentVersions.number,
				createdAt: agentVersions.createdAt,
				createdBy: user.name,
				definition: agentVersions.definition,
				activeVersionId: agents.activeVersionId,
			})
			.from(agentVersions)
			.innerJoin(agents, eq(agents.id, agentVersions.agentId))
			.leftJoin(user, eq(user.id, agentVersions.createdBy))
			.where(eq(agentVersions.agentId, input.agentId))
			.orderBy(desc(agentVersions.number))
			.limit(input.limit + 1)
		// Parsed, so a default filled in by a newer schema does not show as a change.
		const definitions = rows.map((row) => AgentDefinitionV1.safeParse(row.definition).data)
		return {
			versions: rows.slice(0, input.limit).map((row, i) => {
				const before = definitions[i + 1]
				const after = definitions[i]
				return {
					number: row.number,
					createdAt: row.createdAt.toISOString(),
					createdBy: row.createdBy,
					active: row.id === row.activeVersionId,
					changed: before && after ? changedSettings(before, after) : [],
				}
			}),
		}
	},
})

export const restoreAgentVersionOp = defineOperation({
	name: 'restoreAgentVersion',
	summary: 'Restore an earlier version of an agent by saving it as a new active version',
	permission: { kind: 'org', roles: AGENT_ADMIN_ROLES },
	mutates: true,
	http: { method: 'POST', path: '/orgs/:orgId/agents/:agentId/versions/restore' },
	input: RestoreAgentVersionInput,
	output: apiV1SaveVersion,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const agent = { db: ctx.db, organizationId: org.id, agentId: input.agentId }
		return saveAgentVersion({
			...agent,
			ai: ctx.ai,
			background: ctx.background,
			userId: ctx.principal.user.id,
			definition: await versionDefinition({ ...agent, versionNumber: input.versionNumber }),
			hareHosts: ctx.hareHosts ?? [],
		})
	},
})
