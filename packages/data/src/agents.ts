import type { ReasoningEffort } from '@hare/kit'
import { and, eq, inArray, max } from 'drizzle-orm'
import { member } from './auth-schema'
import type { Db } from './index'
import { type Refusal, REFUSALS } from './refusals'
import { agents, agentVersions, modelCatalog, orgBilling } from './schema'

/** What a HareChat turn reads from D1: the agent's active version and whether it may run. */
export interface AgentTurnRow {
	agentId: string
	organizationId: string
	/** Why the agent may not run: its org is suspended, or it is itself paused (stored as `suspended`). */
	blocked: Refusal | null
	/** Whether the agent's org allows voice calls (`org_billing.voice_enabled`). */
	voiceEnabled: boolean
	versionId: string | null
	versionNumber: number | null
	/** Unparsed; the caller validates it against the definition schema. */
	definition: unknown
}

function blockedBy(row: { agentStatus: string; orgStatus: string | null }): Refusal | null {
	const code =
		row.orgStatus === 'suspended'
			? 'org_suspended'
			: row.agentStatus === 'suspended'
				? 'agent_suspended'
				: null
	return code && { code, message: REFUSALS[code] }
}

/** One read per turn. Null when the agent does not exist. */
export async function loadAgentTurn(db: Db, agentId: string): Promise<AgentTurnRow | null> {
	const [row] = await db
		.select({
			agentId: agents.id,
			organizationId: agents.organizationId,
			agentStatus: agents.status,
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

/** Summary of an agent used by a parent agent when building sub-agent delegation tools. */
export interface SubAgentSummary {
	agentId: string
	organizationId: string
	name: string
	status: 'active' | 'suspended'
	description: string
}

/** Loads summaries for the given sub-agent ids in one query. */
export async function loadSubAgentSummaries(
	db: Db,
	agentIds: readonly string[],
): Promise<SubAgentSummary[]> {
	if (agentIds.length === 0) return []
	const rows = await db
		.select({
			agentId: agents.id,
			organizationId: agents.organizationId,
			name: agents.name,
			status: agents.status,
			orgStatus: orgBilling.status,
			definition: agentVersions.definition,
		})
		.from(agents)
		.leftJoin(agentVersions, eq(agentVersions.id, agents.activeVersionId))
		.leftJoin(orgBilling, eq(orgBilling.organizationId, agents.organizationId))
		.where(inArray(agents.id, [...agentIds]))
	return rows.map((row) => {
		const def = row.definition as { description?: unknown } | null
		const suspended = row.status === 'suspended' || row.orgStatus === 'suspended'
		return {
			agentId: row.agentId,
			organizationId: row.organizationId,
			name: row.name,
			status: suspended ? 'suspended' : 'active',
			description: typeof def?.description === 'string' ? def.description : '',
		}
	})
}

/** The catalog's reasoning efforts and context window for the given model ids; unknown ids are absent. */
export async function catalogEfforts(db: Db, ids: readonly string[]) {
	if (ids.length === 0) return []
	const rows = await db
		.select({
			id: modelCatalog.id,
			efforts: modelCatalog.efforts,
			contextWindow: modelCatalog.contextWindow,
		})
		.from(modelCatalog)
		.where(inArray(modelCatalog.id, [...ids]))
	return rows.map((r) => ({
		id: r.id,
		efforts: (r.efforts ?? []) as ReasoningEffort[],
		contextWindow: r.contextWindow,
	}))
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
