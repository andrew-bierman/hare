// The Durable Object instances that hold an agent's chats, files, memory and schedules: who has one, and the
// `agent_instances` list of those that deleting an agent or an account has to destroy.
import { and, eq, inArray, isNotNull, notExists, or, type SQL, sql } from 'drizzle-orm'
import { member } from './auth-schema'
import { connectInstanceName } from './connect'
import type { Db } from './index'
import {
	agentInstances,
	agents,
	agentSkills,
	agentVersions,
	agentWebhookEndpoints,
	ledgerEntries,
} from './schema'

export interface AgentInstance {
	name: string
	agentId: string
	organizationId: string
	userId: string
}

/** D1 caps bound parameters at 100 per statement; a listed instance binds four. */
const INSERT_CHUNK = 24
const IN_CHUNK = 90

function chunked<T>(items: readonly T[], size: number): T[][] {
	const chunks: T[][] = []
	for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size))
	return chunks
}

/** A member's own thread with an agent. */
export const memberThread = (input: Omit<AgentInstance, 'name'>): AgentInstance => ({
	...input,
	name: connectInstanceName(input.agentId, input.userId),
})

/**
 * Lists an isolated run's instance before the run starts. It is one statement, so a deletion either sees the
 * row or has already taken the agent or the membership away; then this is false and the run must not start.
 */
export async function claimAgentInstance(
	db: Db,
	input: { name: string; agentId: string; userId: string },
): Promise<boolean> {
	const claimed = await db
		.insert(agentInstances)
		.select(
			db
				.select({
					name: sql<string>`${input.name}`.as('name'),
					agentId: agents.id,
					organizationId: agents.organizationId,
					userId: member.userId,
					createdAt: sql<Date>`${Date.now()}`.as('created_at'),
				})
				.from(agents)
				.innerJoin(member, eq(member.organizationId, agents.organizationId))
				.where(and(eq(agents.id, input.agentId), eq(member.userId, input.userId)))
				.limit(1),
		)
		// A repeat of the same run: touch the row, so it still comes back.
		.onConflictDoUpdate({ target: agentInstances.name, set: { name: input.name } })
		.returning({ name: agentInstances.name })
	return claimed.length > 0
}

/** Lists instances that are about to be destroyed. */
export async function listForDestruction(db: Db, instances: readonly AgentInstance[]) {
	for (const rows of chunked(instances, INSERT_CHUNK))
		await db.insert(agentInstances).values(rows).onConflictDoNothing()
}

/** True for a listed instance whose agent is gone: what a deletion has still to destroy. */
const isOrphan = (db: Db) =>
	notExists(db.select({ id: agents.id }).from(agents).where(eq(agents.id, agentInstances.agentId)))

/**
 * The listed instances of an agent; or, for an account, all of the user's, and everyone's whose agent is gone
 * from one of these organizations.
 */
export async function listedInstances(
	db: Db,
	of: { agentId: string } | { userId: string; organizationIds: readonly string[] },
): Promise<string[]> {
	const names = (where: SQL | undefined) =>
		db.select({ name: agentInstances.name }).from(agentInstances).where(where)
	const found =
		'agentId' in of
			? [await names(eq(agentInstances.agentId, of.agentId))]
			: await Promise.all([
					names(eq(agentInstances.userId, of.userId)),
					...chunked(of.organizationIds, IN_CHUNK).map((ids) =>
						names(and(inArray(agentInstances.organizationId, ids), isOrphan(db))),
					),
				])
	return [...new Set(found.flat().map((row) => row.name))]
}

/** Instances a deletion listed and did not get to, for the cron to finish. */
export async function orphanedInstances(db: Db, limit: number): Promise<string[]> {
	const rows = await db
		.select({ name: agentInstances.name })
		.from(agentInstances)
		.where(isOrphan(db))
		// Any order but a fixed one, so a few that keep failing cannot hold up the rest.
		.orderBy(sql`random()`)
		.limit(limit)
	return rows.map((row) => row.name)
}

/**
 * Lists a member's threads with an organization's agents, as a statement for the batch that removes them: once
 * they are out, nothing else says which threads were theirs, and deleting their account must find them.
 */
export const listMemberThreads = (db: Db, input: { organizationId: string; userId: string }) =>
	db
		.insert(agentInstances)
		.select(
			db
				.select({
					// The name `connectInstanceName` gives.
					name: sql<string>`${agents.id} || '.' || ${input.userId}`.as('name'),
					agentId: agents.id,
					organizationId: agents.organizationId,
					userId: sql<string>`${input.userId}`.as('user_id'),
					createdAt: sql<Date>`${Date.now()}`.as('created_at'),
				})
				.from(agents)
				.where(eq(agents.organizationId, input.organizationId)),
		)
		.onConflictDoNothing()

/** Drops instances from the list once they are destroyed. */
export async function unlistInstances(db: Db, names: readonly string[]) {
	for (const part of chunked(names, IN_CHUNK))
		await db.delete(agentInstances).where(inArray(agentInstances.name, part))
}

/**
 * Every member thread an organization's agents may have: each current member with each agent, and everyone D1
 * still records for an agent (ledger charges, including those posted under a parent agent; webhook target and
 * creator; agent, version and skill creators), because removing a member leaves their thread behind. Read it
 * before the `agents` row goes, which takes most of those records with it.
 */
export async function organizationThreads(
	db: Db,
	input: { organizationId: string; agentId?: string },
): Promise<AgentInstance[]> {
	const { organizationId, agentId } = input
	const ownAgents = and(
		eq(agents.organizationId, organizationId),
		agentId ? eq(agents.id, agentId) : undefined,
	)
	const [rows, members, ledger, webhooks, versions, skills] = await Promise.all([
		db.select({ agentId: agents.id, createdBy: agents.createdBy }).from(agents).where(ownAgents),
		db
			.select({ userId: member.userId })
			.from(member)
			.where(eq(member.organizationId, organizationId)),
		db
			.selectDistinct({
				agentId: ledgerEntries.agentId,
				parentAgentId: ledgerEntries.parentAgentId,
				userId: ledgerEntries.userId,
				createdBy: ledgerEntries.createdBy,
			})
			.from(ledgerEntries)
			.where(
				and(
					eq(ledgerEntries.organizationId, organizationId),
					or(isNotNull(ledgerEntries.userId), isNotNull(ledgerEntries.createdBy)),
					agentId
						? or(eq(ledgerEntries.agentId, agentId), eq(ledgerEntries.parentAgentId, agentId))
						: undefined,
				),
			),
		db
			.select({
				agentId: agentWebhookEndpoints.agentId,
				targetUserId: agentWebhookEndpoints.targetUserId,
				createdBy: agentWebhookEndpoints.createdBy,
			})
			.from(agentWebhookEndpoints)
			.where(eq(agentWebhookEndpoints.organizationId, organizationId)),
		db
			.selectDistinct({ agentId: agentVersions.agentId, createdBy: agentVersions.createdBy })
			.from(agentVersions)
			.innerJoin(agents, eq(agents.id, agentVersions.agentId))
			.where(ownAgents),
		db
			.selectDistinct({ agentId: agentSkills.agentId, createdBy: agentSkills.createdBy })
			.from(agentSkills)
			.where(eq(agentSkills.organizationId, organizationId)),
	])
	const known = new Set(rows.map((row) => row.agentId))
	const threads = new Map<string, AgentInstance>()
	const add = (agent: string | null, userId: string | null) => {
		if (!agent || !userId || !known.has(agent)) return
		const thread = memberThread({ agentId: agent, organizationId, userId })
		threads.set(thread.name, thread)
	}
	for (const row of rows) {
		add(row.agentId, row.createdBy)
		for (const { userId } of members) add(row.agentId, userId)
	}
	for (const row of ledger)
		for (const agent of [row.agentId, row.parentAgentId]) {
			add(agent, row.userId)
			add(agent, row.createdBy)
		}
	for (const row of webhooks) {
		add(row.agentId, row.targetUserId)
		add(row.agentId, row.createdBy)
	}
	for (const row of [...versions, ...skills]) add(row.agentId, row.createdBy)
	return [...threads.values()]
}

/**
 * One user's threads with agents that still exist, in any organization: those they belong to and those they
 * left, where the ledger still shows they ran an agent.
 */
export async function userThreads(db: Db, userId: string): Promise<AgentInstance[]> {
	const columns = { agentId: agents.id, organizationId: agents.organizationId }
	const [current, former] = await Promise.all([
		db
			.select(columns)
			.from(agents)
			.innerJoin(member, eq(member.organizationId, agents.organizationId))
			.where(eq(member.userId, userId)),
		db
			.selectDistinct(columns)
			.from(ledgerEntries)
			.innerJoin(
				agents,
				or(eq(agents.id, ledgerEntries.agentId), eq(agents.id, ledgerEntries.parentAgentId)),
			)
			.where(eq(ledgerEntries.userId, userId)),
	])
	const threads = new Map<string, AgentInstance>()
	for (const row of [...current, ...former]) {
		const thread = memberThread({ ...row, userId })
		threads.set(thread.name, thread)
	}
	return [...threads.values()]
}
