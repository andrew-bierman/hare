// Typed Drizzle queries for agent-authored `/slug` markdown skills and 90-day inactivity archival.
import {
	isSkillStale,
	isValidSkillSlug,
	normalizeSkillSlug,
	SKILL_ARCHIVE_AFTER_MS,
	SKILL_LIMITS,
	type SkillAuthor,
	type SkillStatus,
} from '@hare/kit/browser'
import { and, asc, count, eq, isNull, lt, or } from 'drizzle-orm'
import type { Db } from './index'
import { agents, agentSkills } from './schema'

export type AgentSkillRow = typeof agentSkills.$inferSelect

export class SkillValidationError extends Error {
	override name = 'SkillValidationError'
}

export class SkillLimitError extends Error {
	override name = 'SkillLimitError'
}

function requireValidSlug(raw: string): string {
	const slug = normalizeSkillSlug(raw)
	if (!isValidSkillSlug(slug)) {
		throw new SkillValidationError(
			`Invalid skill slug "${raw}". Use lowercase letters, numbers, and hyphens starting with a letter (1–${SKILL_LIMITS.maxSlugChars} chars).`,
		)
	}
	return slug
}

/** Lists skills for an agent, ordered alphabetically by slug. */
export async function listAgentSkills(
	db: Db,
	options: {
		agentId: string
		/** When provided, verifies the agent belongs to this org in the same D1 batch (`agentFound`). */
		organizationId?: string
		status?: SkillStatus | 'all'
		/** When `status === 'active'`, excludes skills already past the 90-day inactivity threshold unless false. */
		excludeStale?: boolean
		now?: number
		maxIdleMs?: number
	},
): Promise<{ skills: AgentSkillRow[]; staleSlugs: string[]; agentFound: boolean }> {
	const status = options.status ?? 'active'
	const now = options.now ?? Date.now()
	const maxIdleMs = options.maxIdleMs ?? SKILL_ARCHIVE_AFTER_MS
	const excludeStale = options.excludeStale ?? status === 'active'

	const where =
		status === 'all'
			? eq(agentSkills.agentId, options.agentId)
			: and(eq(agentSkills.agentId, options.agentId), eq(agentSkills.status, status))

	const skillsQuery = db.select().from(agentSkills).where(where).orderBy(asc(agentSkills.slug))
	let rows: AgentSkillRow[]
	if (options.organizationId !== undefined) {
		const [[agent], fetchedRows] = await db.batch([
			db
				.select({ id: agents.id })
				.from(agents)
				.where(
					and(eq(agents.id, options.agentId), eq(agents.organizationId, options.organizationId)),
				)
				.limit(1),
			skillsQuery,
		])
		if (!agent) return { skills: [], staleSlugs: [], agentFound: false }
		rows = fetchedRows
	} else {
		rows = await skillsQuery
	}
	if (!excludeStale) return { skills: rows, staleSlugs: [], agentFound: true }

	const skills: AgentSkillRow[] = []
	const staleSlugs: string[] = []
	for (const row of rows) {
		if (row.status === 'active' && isSkillStale(row, now, maxIdleMs)) {
			staleSlugs.push(row.slug)
			continue
		}
		skills.push(row)
	}
	return { skills, staleSlugs, agentFound: true }
}

/** Reads a single skill by agent and slug (accepts leading `/`). Returns `null` if not found. */
export async function getAgentSkill(
	db: Db,
	options: { agentId: string; slug: string },
): Promise<AgentSkillRow | null> {
	const slug = normalizeSkillSlug(options.slug)
	if (!isValidSkillSlug(slug)) return null
	const [row] = await db
		.select()
		.from(agentSkills)
		.where(and(eq(agentSkills.agentId, options.agentId), eq(agentSkills.slug, slug)))
		.limit(1)
	return row ?? null
}

/**
 * Creates or updates a markdown skill for an agent. Updating an archived skill reactivates it
 * and gives it a fresh 90-day inactivity window via `updatedAt`.
 */
export async function saveAgentSkill(
	db: Db,
	options: {
		organizationId: string
		agentId: string
		slug: string
		title: string
		description: string
		body: string
		authoredBy: SkillAuthor
		createdBy?: string | null
		now?: number
		/** When true, verifies `(agentId, organizationId)` in `agents` inside the existing lookup batch. */
		verifyAgentInOrg?: boolean
	},
): Promise<{ skill: AgentSkillRow; created: boolean; reactivated: boolean }> {
	const slug = requireValidSlug(options.slug)
	// Ownership first: a missing/cross-org agent must 404 even when the
	// title/description/body are also invalid (the pre-batch precedence).
	const existingQuery = db
		.select()
		.from(agentSkills)
		.where(and(eq(agentSkills.agentId, options.agentId), eq(agentSkills.slug, slug)))
		.limit(1)
	const activeCountQuery = db
		.select({ total: count() })
		.from(agentSkills)
		.where(and(eq(agentSkills.agentId, options.agentId), eq(agentSkills.status, 'active')))

	let existing: AgentSkillRow | undefined
	let activeCount: { total: number } | undefined
	if (options.verifyAgentInOrg) {
		const [[agentRow], [existingRow], [countRow]] = await db.batch([
			db
				.select({ id: agents.id })
				.from(agents)
				.where(
					and(eq(agents.id, options.agentId), eq(agents.organizationId, options.organizationId)),
				)
				.limit(1),
			existingQuery,
			activeCountQuery,
		])
		if (!agentRow) {
			const notFound = new Error('Agent not found.')
			notFound.name = 'SkillAgentNotFoundError'
			throw notFound
		}
		existing = existingRow
		activeCount = countRow
	} else {
		;[[existing], [activeCount]] = await db.batch([existingQuery, activeCountQuery])
	}
	const title = options.title.trim()
	const description = options.description.trim()
	const body = options.body.trim()
	if (!title || title.length > SKILL_LIMITS.maxTitleChars) {
		throw new SkillValidationError(
			`Skill title must be between 1 and ${SKILL_LIMITS.maxTitleChars} characters.`,
		)
	}
	if (!description || description.length > SKILL_LIMITS.maxDescriptionChars) {
		throw new SkillValidationError(
			`Skill description must be between 1 and ${SKILL_LIMITS.maxDescriptionChars} characters.`,
		)
	}
	if (!body || body.length > SKILL_LIMITS.maxBodyChars) {
		throw new SkillValidationError(
			`Skill markdown body must be between 1 and ${SKILL_LIMITS.maxBodyChars} characters.`,
		)
	}
	const needsNewActiveSlot = !existing || existing.status === 'archived'
	if (needsNewActiveSlot && (activeCount?.total ?? 0) >= SKILL_LIMITS.maxActivePerAgent) {
		throw new SkillLimitError(
			`This agent already has ${SKILL_LIMITS.maxActivePerAgent} active skills. Archive an unused skill before saving a new one.`,
		)
	}

	const at = new Date(options.now ?? Date.now())
	if (existing) {
		const [updated] = await db
			.update(agentSkills)
			.set({
				title,
				description,
				body,
				authoredBy: options.authoredBy,
				status: 'active',
				archivedAt: null,
				updatedAt: at,
			})
			.where(eq(agentSkills.id, existing.id))
			.returning()
		if (!updated) throw new Error('Skill update returned no row.')
		return {
			skill: updated,
			created: false,
			reactivated: existing.status === 'archived',
		}
	}

	const id = crypto.randomUUID()
	const [inserted] = await db
		.insert(agentSkills)
		.values({
			id,
			organizationId: options.organizationId,
			agentId: options.agentId,
			slug,
			title,
			description,
			body,
			status: 'active',
			authoredBy: options.authoredBy,
			createdBy: options.createdBy ?? null,
			lastUsedAt: null,
			archivedAt: null,
			createdAt: at,
			updatedAt: at,
		})
		.onConflictDoUpdate({
			target: [agentSkills.agentId, agentSkills.slug],
			set: {
				title,
				description,
				body,
				authoredBy: options.authoredBy,
				status: 'active',
				archivedAt: null,
				updatedAt: at,
			},
		})
		.returning()
	if (!inserted) throw new Error('Skill insert returned no row.')
	return { skill: inserted, created: true, reactivated: false }
}

/** Archives an active skill by slug. Returns the updated row, or `null` when no skill matched. */
export async function archiveAgentSkill(
	db: Db,
	options: { agentId: string; organizationId?: string; slug: string; now?: number },
): Promise<{ skill: AgentSkillRow | null; archived: boolean; agentFound: boolean }> {
	const slug = normalizeSkillSlug(options.slug)
	if (!isValidSkillSlug(slug)) return { skill: null, archived: false, agentFound: true }
	const at = new Date(options.now ?? Date.now())
	const updateQuery = db
		.update(agentSkills)
		.set({
			status: 'archived',
			archivedAt: at,
			updatedAt: at,
		})
		.where(
			and(
				eq(agentSkills.agentId, options.agentId),
				eq(agentSkills.slug, slug),
				options.organizationId !== undefined
					? eq(agentSkills.organizationId, options.organizationId)
					: undefined,
			),
		)
		.returning()
	if (options.organizationId !== undefined) {
		const [[agent], [updated]] = await db.batch([
			db
				.select({ id: agents.id })
				.from(agents)
				.where(
					and(eq(agents.id, options.agentId), eq(agents.organizationId, options.organizationId)),
				)
				.limit(1),
			updateQuery,
		])
		if (!agent) return { skill: null, archived: false, agentFound: false }
		return { skill: updated ?? null, archived: Boolean(updated), agentFound: true }
	}
	const [updated] = await updateQuery
	return { skill: updated ?? null, archived: Boolean(updated), agentFound: true }
}

/** Updates `lastUsedAt` when a `/slug` skill is invoked in chat or read by the agent. */
export async function touchAgentSkillUsed(
	db: Db,
	options: { agentId: string; slug: string; now?: number },
): Promise<boolean> {
	const slug = normalizeSkillSlug(options.slug)
	if (!isValidSkillSlug(slug)) return false
	const at = new Date(options.now ?? Date.now())
	const updated = await db
		.update(agentSkills)
		.set({ lastUsedAt: at })
		.where(
			and(
				eq(agentSkills.agentId, options.agentId),
				eq(agentSkills.slug, slug),
				eq(agentSkills.status, 'active'),
			),
		)
		.returning({ id: agentSkills.id })
	return updated.length > 0
}

/**
 * Archives active skills that have not been used (or updated) within `maxIdleMs` (default 90 days).
 * Safe to run on the hourly cron across all agents or scoped to a single `agentId`.
 */
export async function archiveStaleAgentSkills(
	db: Db,
	now = Date.now(),
	options: { agentId?: string; maxIdleMs?: number } = {},
): Promise<{ archivedCount: number; archivedSlugs: string[] }> {
	const maxIdleMs = options.maxIdleMs ?? SKILL_ARCHIVE_AFTER_MS
	const cutoff = new Date(now - maxIdleMs)
	const at = new Date(now)
	const staleCondition = and(
		eq(agentSkills.status, 'active'),
		lt(agentSkills.updatedAt, cutoff),
		or(isNull(agentSkills.lastUsedAt), lt(agentSkills.lastUsedAt, cutoff)),
		...(options.agentId ? [eq(agentSkills.agentId, options.agentId)] : []),
	)
	const archived = await db
		.update(agentSkills)
		.set({ status: 'archived', archivedAt: at })
		.where(staleCondition)
		.returning({ slug: agentSkills.slug })
	return {
		archivedCount: archived.length,
		archivedSlugs: archived.map((r) => r.slug),
	}
}
