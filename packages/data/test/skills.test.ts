import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { SKILL_ARCHIVE_AFTER_MS } from '@hare/kit/browser'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import {
	archiveAgentSkill,
	archiveStaleAgentSkills,
	createDb,
	getAgentSkill,
	listAgentSkills,
	saveAgentSkill,
	SkillValidationError,
	touchAgentSkillUsed,
} from '../src'
import { organization, user } from '../src/auth-schema'
import { agents, agentSkills } from '../src/schema'

const db = createDb(env.DB)
const DAY_MS = 24 * 60 * 60 * 1000

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
})

async function seedAgentFixture() {
	const id = crypto.randomUUID()
	const [userId, orgId, agentId] = [`user_${id}`, `org_${id}`, `agent_${id}`]
	const now = new Date()
	await db.insert(user).values({ id: userId, name: 'Ada', email: `${id}@example.test` })
	await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt: now })
	await db.insert(agents).values({
		id: agentId,
		organizationId: orgId,
		name: 'Skillful',
		templateId: 'assistant',
		createdBy: userId,
	})
	return { userId, orgId, agentId }
}

describe('agent_skills data layer', () => {
	it('creates, updates, archives, and reactivates markdown skills with slug normalization', async () => {
		const { userId, orgId, agentId } = await seedAgentFixture()
		const t0 = Date.UTC(2026, 0, 1)

		const created = await saveAgentSkill(db, {
			organizationId: orgId,
			agentId,
			slug: '/Weekly_Status',
			title: 'Weekly Status',
			description: 'Draft weekly summary.',
			body: '1. Shipped\n2. Blockers',
			authoredBy: 'agent',
			createdBy: userId,
			now: t0,
		})
		expect(created.created).toBe(true)
		expect(created.reactivated).toBe(false)
		expect(created.skill.slug).toBe('weekly-status')
		expect(created.skill.status).toBe('active')
		expect(created.skill.lastUsedAt).toBeNull()

		const updated = await saveAgentSkill(db, {
			organizationId: orgId,
			agentId,
			slug: 'weekly-status',
			title: 'Weekly Status v2',
			description: 'Draft updated weekly summary.',
			body: '1. Highlights\n2. Risks\n3. Next',
			authoredBy: 'agent',
			now: t0 + DAY_MS,
		})
		expect(updated.created).toBe(false)
		expect(updated.reactivated).toBe(false)
		expect(updated.skill.title).toBe('Weekly Status v2')

		const archived = await archiveAgentSkill(db, {
			agentId,
			slug: '/weekly-status',
			now: t0 + 2 * DAY_MS,
		})
		expect(archived.archived).toBe(true)
		expect(archived.skill?.status).toBe('archived')
		expect(archived.skill?.archivedAt?.getTime()).toBe(t0 + 2 * DAY_MS)

		const activeList = await listAgentSkills(db, {
			agentId,
			status: 'active',
			now: t0 + 2 * DAY_MS,
		})
		expect(activeList.skills).toHaveLength(0)

		const reactivated = await saveAgentSkill(db, {
			organizationId: orgId,
			agentId,
			slug: 'weekly-status',
			title: 'Weekly Status v3',
			description: 'Restored weekly summary.',
			body: '1. Wins',
			authoredBy: 'user',
			now: t0 + 3 * DAY_MS,
		})
		expect(reactivated.created).toBe(false)
		expect(reactivated.reactivated).toBe(true)
		expect(reactivated.skill.status).toBe('active')
		expect(reactivated.skill.archivedAt).toBeNull()
	})

	it('tracks lastUsedAt and archives only skills idle past 90 days', async () => {
		const { orgId, agentId } = await seedAgentFixture()
		const t0 = Date.UTC(2026, 0, 1)

		await saveAgentSkill(db, {
			organizationId: orgId,
			agentId,
			slug: 'never-used',
			title: 'Never Used',
			description: 'Will archive after 90 days.',
			body: 'Body A',
			authoredBy: 'agent',
			now: t0,
		})
		await saveAgentSkill(db, {
			organizationId: orgId,
			agentId,
			slug: 'recently-used',
			title: 'Recently Used',
			description: 'Kept alive by lastUsedAt.',
			body: 'Body B',
			authoredBy: 'agent',
			now: t0,
		})

		// Touch `recently-used` at day 60.
		expect(
			await touchAgentSkillUsed(db, { agentId, slug: 'recently-used', now: t0 + 60 * DAY_MS }),
		).toBe(true)

		// At day 91: `never-used` is stale (91d since updatedAt), `recently-used` is fresh (31d since lastUsedAt).
		const day91 = t0 + SKILL_ARCHIVE_AFTER_MS + DAY_MS
		const listed = await listAgentSkills(db, { agentId, status: 'active', now: day91 })
		expect(listed.skills.map((s) => s.slug)).toEqual(['recently-used'])
		expect(listed.staleSlugs).toEqual(['never-used'])

		const swept = await archiveStaleAgentSkills(db, day91, { agentId })
		expect(swept).toEqual({ archivedCount: 1, archivedSlugs: ['never-used'] })

		const archivedRow = await getAgentSkill(db, { agentId, slug: 'never-used' })
		expect(archivedRow?.status).toBe('archived')
		expect(archivedRow?.archivedAt?.getTime()).toBe(day91)

		const freshRow = await getAgentSkill(db, { agentId, slug: 'recently-used' })
		expect(freshRow?.status).toBe('active')
		expect(freshRow?.lastUsedAt?.getTime()).toBe(t0 + 60 * DAY_MS)
	})

	it('reports a missing agent before validating title/description/body when verifying org ownership', async () => {
		const { orgId, agentId } = await seedAgentFixture()
		const other = await seedAgentFixture()
		// Cross-org agent + whitespace title: ownership (404-style) wins over validation.
		await expect(
			saveAgentSkill(db, {
				organizationId: orgId,
				agentId: other.agentId,
				slug: 'cross-org-invalid',
				title: '   ',
				description: 'Valid description.',
				body: 'Valid body.',
				authoredBy: 'user',
				verifyAgentInOrg: true,
			}),
		).rejects.toMatchObject({ name: 'SkillAgentNotFoundError' })
		// In-org agent + same invalid title: validation error, not not-found.
		await expect(
			saveAgentSkill(db, {
				organizationId: orgId,
				agentId,
				slug: 'in-org-invalid',
				title: '   ',
				description: 'Valid description.',
				body: 'Valid body.',
				authoredBy: 'user',
				verifyAgentInOrg: true,
			}),
		).rejects.toThrow(SkillValidationError)
	})

	it('rejects invalid slugs and cascades on agent deletion', async () => {
		const { orgId, agentId } = await seedAgentFixture()
		await expect(
			saveAgentSkill(db, {
				organizationId: orgId,
				agentId,
				slug: '123-invalid',
				title: 'Bad',
				description: 'Bad slug',
				body: 'Body',
				authoredBy: 'agent',
			}),
		).rejects.toThrow(SkillValidationError)

		await saveAgentSkill(db, {
			organizationId: orgId,
			agentId,
			slug: 'cleanup-check',
			title: 'Cleanup',
			description: 'Cascades on delete.',
			body: 'Body',
			authoredBy: 'agent',
		})
		await db.delete(agents).where(eq(agents.id, agentId))
		const remaining = await db.select().from(agentSkills).where(eq(agentSkills.agentId, agentId))
		expect(remaining).toHaveLength(0)
	})
})
