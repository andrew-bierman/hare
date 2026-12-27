import type { ReasoningEffort } from '@hare/kit'
import { and, eq, inArray, max } from 'drizzle-orm'
import { member, user } from './auth-schema'
import type { Db } from './index'
import { agents, agentVersions, modelCatalog, orgBilling } from './schema'

/** What a HareChat turn reads from D1: the agent's active version and whether it may run. */
export interface AgentTurnRow {
	agentId: string
	organizationId: string
	/** `suspended` when either the agent or its org is suspended. */
	status: 'active' | 'suspended'
	/** Whether the agent's org allows voice calls (`org_billing.voice_enabled`). */
	voiceEnabled: boolean
	versionId: string | null
	versionNumber: number | null
	/** Unparsed; the caller validates it against the definition schema. */
	definition: unknown
}

/** The agent row a turn runs with, in one query. Null when the agent does not exist. */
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
	const suspended = row.agentStatus === 'suspended' || row.orgStatus === 'suspended'
	return {
		agentId: row.agentId,
		organizationId: row.organizationId,
		status: suspended ? 'suspended' : 'active',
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

/** A user's standing in the organization that owns an agent. */
export interface MemberAccess {
	organizationId: string
	/** The user's org role, or null when not a member. */
	role: string | null
	/** Whether a platform ban is in force; a ban past its `banExpires` has lapsed. */
	banned: boolean
}

/**
 * The agent's org, the user's role in it and whether they are banned, in one query. Null when the agent
 * does not exist.
 */
export async function loadMemberAccess(
	db: Db,
	options: { agentId: string; userId: string },
): Promise<MemberAccess | null> {
	const [row] = await db
		.select({
			organizationId: agents.organizationId,
			role: member.role,
			banned: user.banned,
			banExpires: user.banExpires,
		})
		.from(agents)
		.leftJoin(
			member,
			and(eq(member.organizationId, agents.organizationId), eq(member.userId, options.userId)),
		)
		.leftJoin(user, eq(user.id, options.userId))
		.where(eq(agents.id, options.agentId))
		.limit(1)
	if (!row) return null
	return {
		organizationId: row.organizationId,
		role: row.role,
		banned: row.banned === true && (!row.banExpires || row.banExpires.getTime() > Date.now()),
	}
}

/** Whether the user may use the agent: its org still lists them as a member and they are not banned. */
export function hasMemberAccess(
	access: MemberAccess | null,
): access is MemberAccess & { role: string } {
	return access !== null && access.role !== null && !access.banned
}

/** When the catalog was last refreshed, or null before the first refresh. */
export async function catalogFetchedAt(db: Db): Promise<Date | null> {
	const [row] = await db.select({ at: max(modelCatalog.fetchedAt) }).from(modelCatalog)
	return row?.at ?? null
}
