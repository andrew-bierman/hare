// Agent version history operations: list and read earlier versions, and restore one as a new
// active version. Versions are immutable, so a restore saves a copy rather than moving the pointer.
import { getAgentVersion, listAgentVersions } from '@hare/data'
import {
	AgentDefinitionV1,
	apiV1AgentVersion,
	apiV1AgentVersions,
	apiV1RestoreVersion,
} from '@hare/definition'
import { defineOperation, OperationError } from './operation'
import { AGENT_ADMIN_ROLES, AgentVersionIdInput, ListAgentVersionsInput } from './schemas'
import { getAgentInOrg, maskTracingEndpoint, saveAgentVersion } from './settings'

type AgentVersionRow = Awaited<ReturnType<typeof listAgentVersions>>['versions'][number]

function toVersionSummary(row: AgentVersionRow) {
	return {
		id: row.id,
		number: row.number,
		createdAt: row.createdAt.toISOString(),
		createdBy: row.createdBy ? { id: row.createdBy, name: row.authorName } : null,
		active: row.active,
	}
}

const NO_SUCH_VERSION = 'No such version for this agent.'

export const listAgentVersionsOp = defineOperation({
	name: 'listAgentVersions',
	summary: 'List the saved versions of an agent, newest first',
	permission: { kind: 'org' },
	mutates: false,
	http: { method: 'GET', path: '/orgs/:orgId/agents/:agentId/versions' },
	input: ListAgentVersionsInput,
	output: apiV1AgentVersions,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		await getAgentInOrg({ db: ctx.db, organizationId: org.id, agentId: input.agentId })
		const page = await listAgentVersions(ctx.db, {
			organizationId: org.id,
			agentId: input.agentId,
			limit: input.limit,
			before: input.before,
		})
		return { versions: page.versions.map(toVersionSummary), nextBefore: page.nextBefore }
	},
})

export const getAgentVersionOp = defineOperation({
	name: 'getAgentVersion',
	summary: 'Get one saved version of an agent with its definition',
	permission: { kind: 'org' },
	mutates: false,
	http: { method: 'GET', path: '/orgs/:orgId/agents/:agentId/versions/:versionId' },
	input: AgentVersionIdInput,
	output: apiV1AgentVersion,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const row = await getAgentVersion(ctx.db, {
			organizationId: org.id,
			agentId: input.agentId,
			versionId: input.versionId,
		})
		if (!row) throw new OperationError('NOT_FOUND', NO_SUCH_VERSION)
		const parsed = AgentDefinitionV1.safeParse(row.definition)
		const issue = parsed.success ? null : parsed.error.issues[0]
		return {
			version: toVersionSummary(row),
			definition: parsed.success ? maskTracingEndpoint(parsed.data) : null,
			problem: parsed.success
				? null
				: `${issue?.path.join('.') || 'definition'}: ${issue?.message ?? 'invalid'}`,
		}
	},
})

export const restoreAgentVersionOp = defineOperation({
	name: 'restoreAgentVersion',
	summary: 'Save a copy of an earlier version of an agent as its new active version',
	permission: { kind: 'org', roles: AGENT_ADMIN_ROLES },
	mutates: true,
	http: { method: 'POST', path: '/orgs/:orgId/agents/:agentId/versions/:versionId/restore' },
	input: AgentVersionIdInput,
	output: apiV1RestoreVersion,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const row = await getAgentVersion(ctx.db, {
			organizationId: org.id,
			agentId: input.agentId,
			versionId: input.versionId,
		})
		if (!row) throw new OperationError('NOT_FOUND', NO_SUCH_VERSION)
		if (row.active) {
			throw new OperationError('CONFLICT', `Version ${row.number} is already active.`)
		}
		try {
			// The stored definition, not the masked one members read, so OTLP credentials survive.
			const saved = await saveAgentVersion({
				db: ctx.db,
				ai: ctx.ai,
				background: ctx.background,
				organizationId: org.id,
				agentId: input.agentId,
				userId: ctx.principal.user.id,
				definition: row.definition,
				hareHosts: ctx.hareHosts ?? [],
			})
			return { ...saved, restoredFromNumber: row.number }
		} catch (error) {
			if (error instanceof OperationError && error.status === 'BAD_REQUEST') {
				throw new OperationError(
					'BAD_REQUEST',
					`Version ${row.number} can no longer be restored: ${error.message}`,
				)
			}
			throw error
		}
	},
})
