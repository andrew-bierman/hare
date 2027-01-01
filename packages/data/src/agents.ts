import type { ReasoningEffort } from '@hare/kit'
import { and, eq, inArray, max, sql } from 'drizzle-orm'
import { member } from './auth-schema'
import type { Db } from './index'
import { type Refusal, REFUSALS } from './refusals'
import { agents, agentVersions, modelCatalog, orgBilling } from './schema'

/** What a HareChat turn reads from D1: the agent's active version and whether it may run. */
export interface AgentTurnRow {
	agentId: string
	organizationId: string
	/** Why the agent may not run: its org is suspended, or it is archived or paused (stored as `suspended`). */
	blocked: Refusal | null
	/** Whether the agent's org allows voice calls (`org_billing.voice_enabled`). */
	voiceEnabled: boolean
	versionId: string | null
	versionNumber: number | null
	/** Unparsed; the caller validates it against the definition schema. */
	definition: unknown
}

/** Why an agent itself may not run, whatever its org's state. */
export function agentRefusal(row: {
	status: string
	archivedAt: Date | null
}): 'agent_archived' | 'agent_suspended' | null {
	if (row.archivedAt) return 'agent_archived'
	return row.status === 'suspended' ? 'agent_suspended' : null
}

function blockedBy(row: {
	agentStatus: string
	archivedAt: Date | null
	orgStatus: string | null
}): Refusal | null {
	const code =
		row.orgStatus === 'suspended'
			? 'org_suspended'
			: agentRefusal({ status: row.agentStatus, archivedAt: row.archivedAt })
	return code && { code, message: REFUSALS[code] }
}

/** One read per turn. Null when the agent does not exist. */
export async function loadAgentTurn(db: Db, agentId: string): Promise<AgentTurnRow | null> {
	const [row] = await db
		.select({
			agentId: agents.id,
			organizationId: agents.organizationId,
			agentStatus: agents.status,
			archivedAt: agents.archivedAt,
			orgStatus: orgBilling.status,
			voiceEnabled: orgBilling.voiceEnabled,
			versionId: agentVersions.id,
			versionNumber: agentVersions.number,
			definition: agentVersions.definition,
		})
		.from(agents)
		.leftJoin(agentVersions, eq(agentVersions.id, agents.activeVersionId))
		.leftJoin(orgBilling, eq(orgBilling.organizationId, agents.organizationId))
		.where(eq(agents.id, agentId))
		.limit(1)
	if (!row) return null
	return {
		agentId: row.agentId,
		organizationId: row.organizationId,
		blocked: blockedBy(row),
		voiceEnabled: row.voiceEnabled ?? true,
		versionId: row.versionId,
		versionNumber: row.versionNumber,
		definition: row.definition,
	}
}

/** Lightweight org-scoped agent lookup that avoids joining `agent_versions` or deserializing the definition JSON. */
export interface AgentAccessRow {
	agentId: string
	organizationId: string
	activeVersionId: string | null
	blocked: Refusal | null
}

/**
 * Checks that `agentId` belongs to `organizationId` without joining `agent_versions`.
 * Set `checkBlocked: true` to also check org/agent suspension status via `org_billing`.
 */
export async function loadAgentAccess(
	db: Db,
	options: { agentId: string; organizationId: string; checkBlocked?: boolean },
): Promise<AgentAccessRow | null> {
	if (!options.checkBlocked) {
		const [row] = await db
			.select({
				agentId: agents.id,
				organizationId: agents.organizationId,
				activeVersionId: agents.activeVersionId,
			})
			.from(agents)
			.where(and(eq(agents.id, options.agentId), eq(agents.organizationId, options.organizationId)))
			.limit(1)
		if (!row) return null
		return {
			agentId: row.agentId,
			organizationId: row.organizationId,
			activeVersionId: row.activeVersionId,
			blocked: null,
		}
	}
	const [row] = await db
		.select({
			agentId: agents.id,
			organizationId: agents.organizationId,
			activeVersionId: agents.activeVersionId,
			agentStatus: agents.status,
			archivedAt: agents.archivedAt,
			orgStatus: orgBilling.status,
		})
		.from(agents)
		.leftJoin(orgBilling, eq(orgBilling.organizationId, agents.organizationId))
		.where(and(eq(agents.id, options.agentId), eq(agents.organizationId, options.organizationId)))
		.limit(1)
	if (!row) return null
	return {
		agentId: row.agentId,
		organizationId: row.organizationId,
		activeVersionId: row.activeVersionId,
		blocked: blockedBy(row),
	}
}

/** Summary of an agent used by a parent agent when building sub-agent delegation tools. */
export interface SubAgentSummary {
	agentId: string
	organizationId: string
	name: string
	status: 'active' | 'suspended'
	description: string
}

/** D1 caps bound parameters at 100 per SQL statement. */
const IN_QUERY_CHUNK_SIZE = 90

function chunkUnique(ids: readonly string[]): string[][] {
	const unique = [...new Set(ids)]
	const chunks: string[][] = []
	for (let i = 0; i < unique.length; i += IN_QUERY_CHUNK_SIZE) {
		chunks.push(unique.slice(i, i + IN_QUERY_CHUNK_SIZE))
	}
	return chunks
}

/** Loads summaries for the given sub-agent ids in deduplicated, D1-safe parallel chunks. */
export async function loadSubAgentSummaries(
	db: Db,
	agentIds: readonly string[],
): Promise<SubAgentSummary[]> {
	const chunks = chunkUnique(agentIds)
	if (chunks.length === 0) return []
	const batches = await Promise.all(
		chunks.map((chunk) =>
			db
				.select({
					agentId: agents.id,
					organizationId: agents.organizationId,
					name: agents.name,
					status: agents.status,
					archivedAt: agents.archivedAt,
					orgStatus: orgBilling.status,
					description: sql<unknown>`CASE WHEN json_type(${agentVersions.definition}, '$.description') = 'text' THEN json_extract(${agentVersions.definition}, '$.description') ELSE '' END`,
				})
				.from(agents)
				.leftJoin(agentVersions, eq(agentVersions.id, agents.activeVersionId))
				.leftJoin(orgBilling, eq(orgBilling.organizationId, agents.organizationId))
				.where(inArray(agents.id, chunk)),
		),
	)
	return batches.flat().map((row) => {
		const suspended = agentRefusal(row) !== null || row.orgStatus === 'suspended'
		return {
			agentId: row.agentId,
			organizationId: row.organizationId,
			name: row.name,
			status: suspended ? 'suspended' : 'active',
			description: typeof row.description === 'string' ? row.description : '',
		}
	})
}

/** The catalog's reasoning efforts and context window for the given model ids; unknown ids are absent. */
export async function catalogEfforts(db: Db, ids: readonly string[]) {
	const chunks = chunkUnique(ids)
	if (chunks.length === 0) return []
	const batches = await Promise.all(
		chunks.map((chunk) =>
			db
				.select({
					id: modelCatalog.id,
					efforts: modelCatalog.efforts,
					contextWindow: modelCatalog.contextWindow,
				})
				.from(modelCatalog)
				.where(inArray(modelCatalog.id, chunk)),
		),
	)
	return batches.flat().map((r) => ({
		id: r.id,
		efforts: (r.efforts ?? []) as ReasoningEffort[],
		contextWindow: r.contextWindow,
	}))
}

/** Whether the agent still exists and the user belongs to its organization. */
export async function isAgentMember(
	db: Db,
	input: { agentId: string; userId: string },
): Promise<boolean> {
	const [row] = await db
		.select({ id: agents.id })
		.from(agents)
		.innerJoin(member, eq(member.organizationId, agents.organizationId))
		.where(and(eq(agents.id, input.agentId), eq(member.userId, input.userId)))
		.limit(1)
	return Boolean(row)
}

/** The user's role in the organization, or null when not a member. */
export async function memberRoleForOrg(
	db: Db,
	options: { organizationId: string; userId: string },
): Promise<string | null> {
	const [row] = await db
		.select({ role: member.role })
		.from(member)
		.where(
			and(eq(member.organizationId, options.organizationId), eq(member.userId, options.userId)),
		)
		.limit(1)
	return row?.role ?? null
}

/** When the catalog was last refreshed, or null before the first refresh. */
export async function catalogFetchedAt(db: Db): Promise<Date | null> {
	const [row] = await db.select({ at: max(modelCatalog.fetchedAt) }).from(modelCatalog)
	return row?.at ?? null
}
