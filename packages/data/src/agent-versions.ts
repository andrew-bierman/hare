// Data access helpers for an agent's immutable version history, always scoped to the owning org.
import { and, desc, eq, lt } from 'drizzle-orm'
import { user } from './auth-schema'
import type { Db } from './index'
import { agents, agentVersions } from './schema'

const versionSummaryColumns = {
	id: agentVersions.id,
	number: agentVersions.number,
	createdAt: agentVersions.createdAt,
	createdBy: agentVersions.createdBy,
	authorName: user.name,
	activeVersionId: agents.activeVersionId,
}

/**
 * One page of an agent's versions, newest first, without their definitions. `before` is the
 * `nextBefore` of the previous page; `nextBefore` is null on the last page.
 */
export async function listAgentVersions(
	db: Db,
	options: { organizationId: string; agentId: string; limit: number; before?: number },
) {
	const rows = await db
		.select(versionSummaryColumns)
		.from(agentVersions)
		.innerJoin(agents, eq(agents.id, agentVersions.agentId))
		.leftJoin(user, eq(user.id, agentVersions.createdBy))
		.where(
			and(
				eq(agents.id, options.agentId),
				eq(agents.organizationId, options.organizationId),
				options.before === undefined ? undefined : lt(agentVersions.number, options.before),
			),
		)
		.orderBy(desc(agentVersions.number))
		.limit(options.limit + 1)
	const page = rows.slice(0, options.limit)
	return {
		versions: page.map(({ activeVersionId, ...row }) => ({
			...row,
			active: activeVersionId === row.id,
		})),
		nextBefore: rows.length > options.limit ? (page.at(-1)?.number ?? null) : null,
	}
}

/** One version with its stored definition, or null unless it belongs to `agentId` in `organizationId`. */
export async function getAgentVersion(
	db: Db,
	options: { organizationId: string; agentId: string; versionId: string },
) {
	const [row] = await db
		.select({ ...versionSummaryColumns, definition: agentVersions.definition })
		.from(agentVersions)
		.innerJoin(agents, eq(agents.id, agentVersions.agentId))
		.leftJoin(user, eq(user.id, agentVersions.createdBy))
		.where(
			and(
				eq(agentVersions.id, options.versionId),
				eq(agents.id, options.agentId),
				eq(agents.organizationId, options.organizationId),
			),
		)
		.limit(1)
	if (!row) return null
	const { activeVersionId, ...version } = row
	return { ...version, active: activeVersionId === version.id }
}
