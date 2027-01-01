import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb, RUN_STALE_MS } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import {
	agentRuns,
	agentRunTools,
	agents,
	agentWebhookEndpoints,
	orgBilling,
} from '@hare/data/schema'
import { apiV1Activity } from '@hare/definition'
import { beforeAll, describe, expect, it } from 'vitest'
import { getActivityOp, invoke, type Principal } from '../src'

const db = createDb(env.DB)
/** Noon in New York on 15 July 2026. */
const NOW = Date.UTC(2026, 6, 15, 16)
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

async function seedOrg() {
	const id = crypto.randomUUID()
	const principal: Principal = {
		user: { id: `user-${id}`, name: 'Ada', email: `${id}@example.com`, image: null },
		isPlatformAdmin: async () => false,
	}
	await db.insert(user).values({ ...principal.user, emailVerified: true })
	await db.insert(organization).values({ id, name: 'Org', slug: id, createdAt: new Date() })
	await db.insert(orgBilling).values({ organizationId: id, timezone: 'America/New_York' })
	await db.insert(member).values({
		id: `member-${id}`,
		organizationId: id,
		userId: principal.user.id,
		role: 'member',
		createdAt: new Date(),
	})
	return { orgId: id, principal }
}

async function seedAgent(orgId: string, name: string) {
	const id = crypto.randomUUID()
	await db.insert(agents).values({ id, organizationId: orgId, name, templateId: 'assistant' })
	return id
}

async function seedRun(
	run: { orgId: string; agentId: string; startedAt: number; ms?: number } & Partial<
		Omit<typeof agentRuns.$inferInsert, 'startedAt'>
	>,
) {
	const { orgId, startedAt, ms, ...rest } = run
	const id = crypto.randomUUID()
	const end = ms === undefined ? null : new Date(startedAt + ms)
	await db.insert(agentRuns).values({
		id,
		organizationId: orgId,
		trigger: 'chat',
		status: end ? 'completed' : 'running',
		model: '@cf/test/plain',
		updatedAt: end ?? new Date(startedAt),
		endedAt: end,
		...rest,
		startedAt: new Date(startedAt),
	})
	return id
}

const read = (seeded: { orgId: string; principal: Principal }, input: { days?: number } = {}) =>
	invoke(getActivityOp, { db, now: () => NOW }, seeded.principal, input, seeded.orgId)

describe('getActivity', () => {
	it('is empty but complete for an org that has run nothing', async () => {
		const activity = await read(await seedOrg())
		expect(apiV1Activity.parse(activity)).toEqual(activity)
		expect(activity).toMatchObject({
			timeZone: 'America/New_York',
			days: 7,
			live: [],
			recent: [],
			failures: [],
			topAgents: [],
			tools: [],
			triggers: [],
			totals: { runs: 0, medianDurationMs: null },
		})
		expect(activity.daily.map((d) => d.date)).toEqual([
			'2026-07-09',
			'2026-07-10',
			'2026-07-11',
			'2026-07-12',
			'2026-07-13',
			'2026-07-14',
			'2026-07-15',
		])
	})

	it('separates live runs from finished ones and leaves out a run whose agent went away', async () => {
		const org = await seedOrg()
		const agentId = await seedAgent(org.orgId, 'Scout')
		const at = { orgId: org.orgId, agentId }
		const live = await seedRun({ ...at, startedAt: NOW - MINUTE })
		await seedRun({ ...at, startedAt: NOW - RUN_STALE_MS - MINUTE })
		const finished = await seedRun({ ...at, startedAt: NOW - 5 * MINUTE, ms: 4_000 })

		const activity = await read(org)
		expect(activity.live).toEqual([
			expect.objectContaining({ id: live, agentName: 'Scout', endedAt: null, durationMs: null }),
		])
		expect(activity.recent).toEqual([
			expect.objectContaining({ id: finished, status: 'completed', durationMs: 4_000 }),
		])
		expect(activity.totals.runs).toBe(1)
	})

	it('totals outcomes, the median duration, tokens and tool failures', async () => {
		const org = await seedOrg()
		const [busy, quiet] = [await seedAgent(org.orgId, 'Busy'), await seedAgent(org.orgId, 'Quiet')]
		const at = { orgId: org.orgId, agentId: busy, startedAt: NOW - 10 * MINUTE }
		const first = await seedRun({ ...at, ms: 1_000, inputTokens: 100, outputTokens: 20 })
		await seedRun({ ...at, ms: 3_000 })
		await seedRun({ ...at, ms: 60_000 })
		await seedRun({ ...at, ms: 90_000, status: 'error', toolCalls: 3, toolFailures: 2 })
		await seedRun({ ...at, ms: 90_000, status: 'aborted' })
		const second = await seedRun({ ...at, agentId: quiet, ms: 90_000, status: 'interrupted' })
		await db.insert(agentRunTools).values([
			{ runId: first, server: 'github', tool: 'search', calls: 2, failures: 1 },
			{ runId: second, server: 'github', tool: 'search', calls: 3, failures: 1 },
			{ runId: first, tool: 'web_search', calls: 1 },
		])

		const activity = await read(org)
		expect(activity.totals).toEqual({
			runs: 6,
			completed: 3,
			failed: 2,
			stopped: 1,
			medianDurationMs: 3_000,
			inputTokens: 100,
			outputTokens: 20,
			toolCalls: 3,
			toolFailures: 2,
		})
		expect(activity.topAgents).toMatchObject([
			{ agentName: 'Busy', runs: 5, failed: 1, tokens: 120 },
			{ agentName: 'Quiet', runs: 1, failed: 1 },
		])
		expect(activity.tools).toEqual([
			{ tool: 'search', server: 'github', calls: 5, failures: 2 },
			{ tool: 'web_search', server: null, calls: 1, failures: 0 },
		])
	})

	it('lists failures that newer runs pushed out of the latest ones, within the window', async () => {
		const org = await seedOrg()
		const agentId = await seedAgent(org.orgId, 'Scout')
		const at = { orgId: org.orgId, agentId, ms: 1_000 }
		const errored = await seedRun({ ...at, startedAt: NOW - 2 * DAY, status: 'error' })
		const interrupted = await seedRun({ ...at, startedAt: NOW - DAY, status: 'interrupted' })
		await seedRun({ ...at, startedAt: NOW - DAY, status: 'aborted' })
		const old = await seedRun({ ...at, startedAt: NOW - 8 * DAY, status: 'error' })
		for (let i = 1; i <= 10; i += 1) await seedRun({ ...at, startedAt: NOW - i * MINUTE })

		const week = await read(org)
		expect(week.recent.every((run) => run.status === 'completed')).toBe(true)
		expect(week.failures.map((run) => run.id)).toEqual([interrupted, errored])
		expect((await read(org, { days: 30 })).failures.map((run) => run.id)).toEqual([
			interrupted,
			errored,
			old,
		])
	})

	it('caps the listed failures but counts them all', async () => {
		const org = await seedOrg()
		const agentId = await seedAgent(org.orgId, 'Scout')
		for (let i = 1; i <= 22; i += 1) {
			const startedAt = NOW - i * MINUTE
			await seedRun({ orgId: org.orgId, agentId, startedAt, ms: 1_000, status: 'error' })
		}
		const activity = await read(org)
		expect(activity.failures).toHaveLength(20)
		expect(activity.totals.failed).toBe(22)
	})

	it('counts days in the org timezone and leaves out runs before the window', async () => {
		const org = await seedOrg()
		const agentId = await seedAgent(org.orgId, 'Scout')
		const at = { orgId: org.orgId, agentId, ms: 1_000 }
		// 03:30 UTC is still the evening before in New York.
		await seedRun({ ...at, startedAt: Date.UTC(2026, 6, 15, 3, 30), outputTokens: 7 })
		await seedRun({ ...at, startedAt: NOW - 8 * DAY })
		const { daily, totals } = await read(org)
		expect(daily.filter((d) => d.runs > 0)).toEqual([
			{ date: '2026-07-14', runs: 1, failed: 0, tokens: 7 },
		])
		expect(totals.runs).toBe(1)
		expect((await read(org, { days: 30 })).totals.runs).toBe(2)
	})

	it('lists schedules that ran and every webhook endpoint, latest first', async () => {
		const org = await seedOrg()
		const agentId = await seedAgent(org.orgId, 'Nightly')
		const at = { orgId: org.orgId, agentId, ms: 1_000 }
		await seedRun({ ...at, trigger: 'schedule', startedAt: NOW - DAY, status: 'error' })
		await db.insert(agentWebhookEndpoints).values({
			id: crypto.randomUUID(),
			agentId,
			organizationId: org.orgId,
			targetUserId: org.principal.user.id,
			secretCiphertext: 'x',
			secretIv: 'x',
			enabled: false,
			lastStatus: 'rejected',
			lastReceivedAt: new Date(NOW - MINUTE),
		})
		expect((await read(org)).triggers).toEqual([
			{
				agentId,
				agentName: 'Nightly',
				kind: 'webhook',
				runs: 0,
				failed: 0,
				lastRunAt: null,
				enabled: false,
				lastDelivery: 'rejected',
			},
			{
				agentId,
				agentName: 'Nightly',
				kind: 'schedule',
				runs: 1,
				failed: 1,
				lastRunAt: NOW - DAY,
				enabled: null,
				lastDelivery: null,
			},
		])
	})

	it("never shows another org's runs, and refuses someone who is not a member", async () => {
		const [mine, theirs] = [await seedOrg(), await seedOrg()]
		const agentId = await seedAgent(theirs.orgId, 'Secret')
		await seedRun({ orgId: theirs.orgId, agentId, startedAt: NOW - MINUTE })
		await seedRun({
			orgId: theirs.orgId,
			agentId,
			startedAt: NOW - MINUTE,
			ms: 1_000,
			status: 'error',
		})
		expect(await read(mine)).toMatchObject({ live: [], failures: [] })
		await expect(read({ orgId: theirs.orgId, principal: mine.principal })).rejects.toMatchObject({
			httpStatus: 403,
		})
	})

	it('computes activity in two D1 batch round-trips including even-count median duration', async () => {
		const org = await seedOrg()
		const agentId = await seedAgent(org.orgId, 'Batcher')
		await seedRun({ orgId: org.orgId, agentId, startedAt: NOW - 10 * MINUTE, ms: 1_000 })
		await seedRun({ orgId: org.orgId, agentId, startedAt: NOW - 9 * MINUTE, ms: 2_000 })
		await seedRun({ orgId: org.orgId, agentId, startedAt: NOW - 8 * MINUTE, ms: 5_000 })
		await seedRun({ orgId: org.orgId, agentId, startedAt: NOW - 7 * MINUTE, ms: 9_000 })

		let batchCalls = 0
		const wrappedD1 = new Proxy(env.DB, {
			get(target, prop) {
				if (prop === 'batch') {
					return (stmts: D1PreparedStatement[]) => {
						batchCalls += 1
						return target.batch(stmts)
					}
				}
				const value = Reflect.get(target, prop, target)
				return typeof value === 'function' ? value.bind(target) : value
			},
		})
		const activity = await invoke(
			getActivityOp,
			{ db: createDb(wrappedD1), now: () => NOW },
			org.principal,
			{},
			org.orgId,
		)
		// 2 D1 batches total (initial + window incl. median), no 3rd round-trip for median.
		expect(batchCalls).toBe(2)
		expect(activity.totals.completed).toBe(4)
		expect(activity.totals.medianDurationMs).toBe(2_000)
	})

	it('aggregates high-density 15-minute buckets accurately across UTC and DST-aware timezones', async () => {
		const nyOrg = await seedOrg()
		const nyAgent = await seedAgent(nyOrg.orgId, 'HighDensityNY')
		// Seed >7 distinct 15-minute buckets across multiple days in America/New_York to exercise the boundary binary search.
		for (let i = 0; i < 12; i++) {
			await seedRun({
				orgId: nyOrg.orgId,
				agentId: nyAgent,
				startedAt: NOW - i * 3 * 60 * MINUTE,
				ms: 500,
				outputTokens: 10,
			})
		}
		const nyActivity = await read(nyOrg, { days: 7 })
		expect(nyActivity.totals.runs).toBe(12)
		expect(nyActivity.daily.reduce((acc, d) => acc + d.runs, 0)).toBe(12)
		expect(nyActivity.daily.reduce((acc, d) => acc + d.tokens, 0)).toBe(120)
		expect(nyActivity.daily.filter((d) => d.runs > 0)).toEqual([
			{ date: '2026-07-14', runs: 7, failed: 0, tokens: 70 },
			{ date: '2026-07-15', runs: 5, failed: 0, tokens: 50 },
		])

		const utcOrg = await seedOrg()
		const utcId = crypto.randomUUID()
		await db
			.insert(organization)
			.values({ id: utcId, name: 'UTC Org', slug: utcId, createdAt: new Date() })
		await db.insert(orgBilling).values({ organizationId: utcId, timezone: 'UTC' })
		await db.insert(member).values({
			id: `member-${utcId}`,
			organizationId: utcId,
			userId: utcOrg.principal.user.id,
			role: 'member',
			createdAt: new Date(),
		})
		const utcAgent = await seedAgent(utcId, 'UtcAgent')
		await seedRun({
			orgId: utcId,
			agentId: utcAgent,
			startedAt: NOW - 30 * MINUTE,
			ms: 500,
			inputTokens: 25,
		})
		await seedRun({
			orgId: utcId,
			agentId: utcAgent,
			startedAt: NOW - DAY - 30 * MINUTE,
			ms: 500,
			inputTokens: 15,
		})
		const utcActivity = await read({ orgId: utcId, principal: utcOrg.principal }, { days: 7 })
		expect(utcActivity.timeZone).toBe('UTC')
		expect(utcActivity.daily.reduce((acc, d) => acc + d.runs, 0)).toBe(2)
		expect(utcActivity.daily.reduce((acc, d) => acc + d.tokens, 0)).toBe(40)
		expect(utcActivity.daily.filter((d) => d.runs > 0)).toEqual([
			{ date: '2026-07-14', runs: 1, failed: 0, tokens: 15 },
			{ date: '2026-07-15', runs: 1, failed: 0, tokens: 25 },
		])
	})
})
