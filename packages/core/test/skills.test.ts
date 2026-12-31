// Agent skills HTTP/core operations + SubrequestBudget re-export checks against real D1.
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import { agents, agentSkills } from '@hare/data/schema'
import { SKILL_ARCHIVE_AFTER_MS, SKILL_LIMITS } from '@hare/kit/browser'
import { beforeAll, describe, expect, it } from 'vitest'
import { createApi, createSubrequestBudget, saveAgentSkillOp, SubrequestBudgetError } from '../src'

const db = createDb(env.DB)
const DAY_MS = 24 * 60 * 60 * 1000

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

async function seed(role: 'owner' | 'admin' | 'member') {
	const id = crypto.randomUUID()
	const [userId, orgId, agentId] = [`user-${id}`, `org-${id}`, `agent-${id}`]
	const now = new Date()
	await db.insert(user).values({ id: userId, name: 'S', email: `${id}@example.test` })
	await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt: now })
	await db
		.insert(member)
		.values({ id: `m-${id}`, organizationId: orgId, userId, role, createdAt: now })
	await db.insert(agents).values({
		id: agentId,
		organizationId: orgId,
		name: 'Crafty',
		templateId: 'assistant',
		templateVersion: 1,
		createdBy: userId,
	})
	return { userId, orgId, agentId }
}

function apiFor(userId: string, now?: () => number) {
	return createApi({
		db,
		mode: 'hosted',
		...(now && { now }),
		principal: () =>
			Promise.resolve({
				user: { id: userId, name: 'S', email: `${userId}@example.test`, image: null },
				isPlatformAdmin: () => Promise.resolve(false),
			}),
	})
}

describe('agent skills API operations', () => {
	it('lets owners/admins save, list, and archive /slug skills and auto-archives stale skills on read', async () => {
		const fx = await seed('owner')
		let clock = Date.UTC(2026, 0, 1)
		const api = apiFor(fx.userId, () => clock)

		const saveRes = await api.handle(
			new Request(
				`https://hare.test/api/v1/orgs/${fx.orgId}/agents/${fx.agentId}/skills/release-notes`,
				{
					method: 'PUT',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						title: 'Release Notes',
						description: 'Format merged PRs into user-facing release notes.',
						body: '## Steps\n1. Group by feature and fix.\n2. Keep bullets concise.',
					}),
				},
			),
		)
		expect(saveRes.status).toBe(200)
		const saved = (await saveRes.json()) as {
			created: boolean
			skill: { slug: string; command: string; status: string }
		}
		expect(saved.created).toBe(true)
		expect(saved.skill).toMatchObject({
			slug: 'release-notes',
			command: '/release-notes',
			status: 'active',
		})

		const listRes = await api.handle(
			new Request(`https://hare.test/api/v1/orgs/${fx.orgId}/agents/${fx.agentId}/skills`),
		)
		expect(listRes.status).toBe(200)
		const listed = (await listRes.json()) as { skills: Array<{ slug: string }> }
		expect(listed.skills.map((s) => s.slug)).toEqual(['release-notes'])

		// Advance clock past 90 days; active listing sweeps & hides the stale skill.
		clock += SKILL_ARCHIVE_AFTER_MS + DAY_MS
		const staleListRes = await api.handle(
			new Request(`https://hare.test/api/v1/orgs/${fx.orgId}/agents/${fx.agentId}/skills`),
		)
		expect(staleListRes.status).toBe(200)
		expect(((await staleListRes.json()) as { skills: unknown[] }).skills).toEqual([])

		const archivedListRes = await api.handle(
			new Request(
				`https://hare.test/api/v1/orgs/${fx.orgId}/agents/${fx.agentId}/skills?status=archived`,
			),
		)
		expect(archivedListRes.status).toBe(200)
		expect(
			((await archivedListRes.json()) as { skills: Array<{ slug: string; status: string }> })
				.skills,
		).toEqual([expect.objectContaining({ slug: 'release-notes', status: 'archived' })])

		// Re-saving reactivates, then explicit DELETE archives it.
		const reactivateRes = await api.handle(
			new Request(
				`https://hare.test/api/v1/orgs/${fx.orgId}/agents/${fx.agentId}/skills/release-notes`,
				{
					method: 'PUT',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						title: 'Release Notes',
						description: 'Format merged PRs into user-facing release notes.',
						body: '## Steps\n1. Group by feature and fix.',
					}),
				},
			),
		)
		expect(reactivateRes.status).toBe(200)
		expect(((await reactivateRes.json()) as { reactivated: boolean }).reactivated).toBe(true)

		const delRes = await api.handle(
			new Request(
				`https://hare.test/api/v1/orgs/${fx.orgId}/agents/${fx.agentId}/skills/release-notes`,
				{ method: 'DELETE' },
			),
		)
		expect(delRes.status).toBe(200)
		expect(await delRes.json()).toEqual({ archived: true, slug: 'release-notes' })
	})

	it('allows members to list skills while refusing member writes and cross-org access', async () => {
		const memberFx = await seed('member')
		const otherOrgFx = await seed('owner')
		const memberApi = apiFor(memberFx.userId)
		const otherApi = apiFor(otherOrgFx.userId)

		const listRes = await memberApi.handle(
			new Request(
				`https://hare.test/api/v1/orgs/${memberFx.orgId}/agents/${memberFx.agentId}/skills`,
			),
		)
		expect(listRes.status).toBe(200)

		const writeRes = await memberApi.handle(
			new Request(
				`https://hare.test/api/v1/orgs/${memberFx.orgId}/agents/${memberFx.agentId}/skills/blocked`,
				{
					method: 'PUT',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ title: 'Blocked', description: 'Nope', body: 'Body' }),
				},
			),
		)
		expect(writeRes.status).toBe(403)

		const crossOrgRes = await otherApi.handle(
			new Request(
				`https://hare.test/api/v1/orgs/${otherOrgFx.orgId}/agents/${memberFx.agentId}/skills`,
			),
		)
		expect(crossOrgRes.status).toBe(404)
	})

	it('saveAgentSkillOp reports a missing/cross-org agent as 404 even when the title is invalid', async () => {
		const fx = await seed('owner')
		const other = await seed('owner')
		// Direct run bypasses zod, so a whitespace-only title reaches the data layer:
		// ownership must win over title validation, as it did before batching.
		await expect(
			saveAgentSkillOp.run(
				{
					db,
					principal: {
						user: { id: fx.userId, name: 'S', email: `${fx.userId}@example.test`, image: null },
						isPlatformAdmin: () => Promise.resolve(false),
					},
					org: { id: fx.orgId, role: 'owner' },
				},
				{
					agentId: other.agentId,
					slug: 'cross-org-invalid',
					title: '   ',
					description: 'Valid description.',
					body: 'Valid body.',
				},
			),
		).rejects.toMatchObject({ status: 'NOT_FOUND' })
		// Sanity: the same invalid title for an in-org agent is a validation error, not 404.
		await expect(
			saveAgentSkillOp.run(
				{
					db,
					principal: {
						user: { id: fx.userId, name: 'S', email: `${fx.userId}@example.test`, image: null },
						isPlatformAdmin: () => Promise.resolve(false),
					},
					org: { id: fx.orgId, role: 'owner' },
				},
				{
					agentId: fx.agentId,
					slug: 'in-org-invalid',
					title: '   ',
					description: 'Valid description.',
					body: 'Valid body.',
				},
			),
		).rejects.toMatchObject({ status: 'BAD_REQUEST' })
	})

	it('batches agent org-ownership checks with list, save, and archive skill D1 operations', async () => {
		const fx = await seed('owner')
		const other = await seed('owner')
		let batchCalls = 0
		let standaloneRuns = 0
		let batchSizes: number[] = []
		const wrapStatement = (stmt: D1PreparedStatement): D1PreparedStatement =>
			new Proxy(stmt, {
				get(target, prop) {
					const record = target as unknown as Record<PropertyKey, unknown>
					if (prop === 'all' || prop === 'run' || prop === 'raw') {
						const fn = record[prop] as (...args: unknown[]) => unknown
						return (...args: unknown[]) => {
							standaloneRuns += 1
							return fn.apply(target, args)
						}
					}
					if (prop === 'bind') {
						const fn = record.bind as (...args: unknown[]) => D1PreparedStatement
						return (...args: unknown[]) => wrapStatement(fn.apply(target, args))
					}
					const value = record[prop]
					return typeof value === 'function'
						? (value as (...args: unknown[]) => unknown).bind(target)
						: value
				},
			})
		const wrappedD1 = new Proxy(env.DB, {
			get(target, prop) {
				if (prop === 'batch') {
					return (stmts: D1PreparedStatement[]) => {
						batchCalls += 1
						batchSizes.push(stmts.length)
						return target.batch(stmts)
					}
				}
				if (prop === 'prepare') {
					return (sql: string) => wrapStatement(target.prepare(sql))
				}
				const record = target as unknown as Record<PropertyKey, unknown>
				const value = record[prop]
				return typeof value === 'function'
					? (value as (...args: unknown[]) => unknown).bind(target)
					: value
			},
		})
		const api = createApi({
			db: createDb(wrappedD1),
			mode: 'hosted',
			principal: () =>
				Promise.resolve({
					user: { id: fx.userId, name: 'S', email: `${fx.userId}@example.test`, image: null },
					isPlatformAdmin: () => Promise.resolve(false),
				}),
		})

		const reset = () => {
			batchCalls = 0
			standaloneRuns = 0
			batchSizes = []
		}
		const skillUrl = (agentId: string, slug?: string) =>
			`https://hare.test/api/v1/orgs/${fx.orgId}/agents/${agentId}/skills${slug ? `/${slug}` : ''}`
		const saveBody = JSON.stringify({
			title: 'Release Notes',
			description: 'Format merged PRs into user-facing release notes.',
			body: '## Steps\n1. Group by feature and fix.',
		})

		// Auth org-membership lookup uses 1 standalone select; listAgentSkills uses 1 db.batch([agent, skills]).
		reset()
		const listRes = await api.handle(new Request(skillUrl(fx.agentId)))
		expect(listRes.status).toBe(200)
		expect(batchCalls).toBe(1)
		expect(batchSizes).toEqual([2])
		expect(standaloneRuns).toBe(1)

		// saveAgentSkill verifies ownership in the same 3-statement batch as existing + active count.
		reset()
		const saveRes = await api.handle(
			new Request(skillUrl(fx.agentId, 'release-notes'), {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: saveBody,
			}),
		)
		expect(saveRes.status).toBe(200)
		expect(batchCalls).toBe(1)
		expect(batchSizes).toEqual([3])

		// Cross-org save rejects with 404 from the ownership statement in the same 3-statement batch.
		reset()
		const crossOrgSave = await api.handle(
			new Request(skillUrl(other.agentId, 'cross-org'), {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: saveBody,
			}),
		)
		expect(crossOrgSave.status).toBe(404)
		expect(batchCalls).toBe(1)
		expect(batchSizes).toEqual([3])

		// archiveAgentSkill uses 1 db.batch([agent, archiveUpdate]).
		reset()
		const delRes = await api.handle(
			new Request(skillUrl(fx.agentId, 'nonexistent'), { method: 'DELETE' }),
		)
		expect(delRes.status).toBe(200)
		expect(batchCalls).toBe(1)
		expect(batchSizes).toEqual([2])
		expect(standaloneRuns).toBe(1)

		// Active-skill limit is enforced from the count read in the save batch.
		const now = new Date()
		const seededSkills = Array.from({ length: SKILL_LIMITS.maxActivePerAgent }, (_, i) => {
			const slug = `limit-${String(i).padStart(2, '0')}`
			return {
				id: crypto.randomUUID(),
				organizationId: fx.orgId,
				agentId: fx.agentId,
				slug,
				title: `Limit ${i}`,
				description: 'Existing active skill.',
				body: 'Body',
				status: 'active' as const,
				authoredBy: 'user' as const,
				createdAt: now,
				updatedAt: now,
			}
		})
		for (let i = 0; i < seededSkills.length; i += 5) {
			await db.insert(agentSkills).values(seededSkills.slice(i, i + 5))
		}
		reset()
		const overLimitRes = await api.handle(
			new Request(skillUrl(fx.agentId, 'one-too-many'), {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: saveBody,
			}),
		)
		expect(overLimitRes.status).toBe(400)
		expect(batchCalls).toBe(1)
		expect(batchSizes).toEqual([3])

		// Updating an existing active skill needs no new slot and still batches the ownership check.
		reset()
		const updateAtLimitRes = await api.handle(
			new Request(skillUrl(fx.agentId, 'limit-00'), {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: saveBody,
			}),
		)
		expect(updateAtLimitRes.status).toBe(200)
		expect(batchCalls).toBe(1)
		expect(batchSizes).toEqual([3])
	})
})

describe('@hare/core SubrequestBudget re-export', () => {
	it('enforces reserved headroom before exhausting total budget', () => {
		const budget = createSubrequestBudget({ limit: 5, reserve: 2 })
		budget.consume({ cost: 3, kind: 'mcp', label: 'mcp_call' })
		expect(budget.isExhausted()).toBe(true)
		expect(() => budget.consume({ cost: 1, kind: 'web_search' })).toThrow(SubrequestBudgetError)
		expect(budget.consume({ cost: 2, kind: 'llm', allowReserve: true }).remainingTotal).toBe(0)
	})
})
