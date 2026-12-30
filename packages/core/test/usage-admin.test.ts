// Org usage summaries, daily spend, ledger pagination, and platform admin billing operations over real D1.
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { charge, createDb, DEFAULT_MARKUP_BPS, grant } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import { agents, orgBilling, reconcileRuns } from '@hare/data/schema'
import { dayStart } from '@hare/kit/browser'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { createApi, type OrgRole } from '../src'

const db = createDb(env.DB)
/** Noon EDT (16:00 UTC) on 15 July 2026. */
const NOW = Date.UTC(2026, 6, 15, 16, 0, 0)
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

async function seedOrg(
	options: {
		role?: OrgRole
		name?: string
		createdAt?: Date
		timezone?: string
	} = {},
) {
	const id = crypto.randomUUID()
	const [userId, orgId] = [`user-${id}`, `org-${id}`]
	const createdAt = options.createdAt ?? new Date()
	await db.insert(user).values({ id: userId, name: 'Ada', email: `${id}@example.test` })
	await db.insert(organization).values({
		id: orgId,
		name: options.name ?? `Org ${id.slice(0, 6)}`,
		slug: orgId,
		createdAt,
	})
	await db.insert(member).values({
		id: `m-${id}`,
		organizationId: orgId,
		userId,
		role: options.role ?? 'owner',
		createdAt,
	})
	if (options.timezone !== undefined) {
		await db.insert(orgBilling).values({ organizationId: orgId, timezone: options.timezone })
	}
	return { userId, orgId }
}

async function addMember(options: { orgId: string; role: OrgRole }) {
	const id = crypto.randomUUID()
	const userId = `user-${id}`
	await db.insert(user).values({ id: userId, name: 'Bob', email: `${id}@example.test` })
	await db.insert(member).values({
		id: `m-${id}`,
		organizationId: options.orgId,
		userId,
		role: options.role,
		createdAt: new Date(),
	})
	return { userId }
}

async function seedAgent(orgId: string, name: string) {
	const id = `agent-${crypto.randomUUID()}`
	await db.insert(agents).values({
		id,
		organizationId: orgId,
		name,
		templateId: 'assistant',
		templateVersion: 1,
	})
	return id
}

function apiFor(options: {
	userId: string | null
	isPlatformAdmin?: boolean
	mode?: 'hosted' | 'self'
	now?: () => number
}) {
	return createApi({
		db,
		mode: options.mode ?? 'hosted',
		...(options.now && { now: options.now }),
		principal: async () =>
			options.userId
				? {
						user: {
							id: options.userId,
							name: 'Ada',
							email: `${options.userId}@example.test`,
							image: null,
						},
						isPlatformAdmin: async () => options.isPlatformAdmin ?? false,
					}
				: null,
	})
}

async function callJson<T>(
	api: ReturnType<typeof createApi>,
	method: string,
	path: string,
	body?: Record<string, unknown>,
) {
	const res = await api.handle(
		new Request(`https://hare.test/api/v1${path}`, {
			method,
			...(body !== undefined && {
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(body),
			}),
		}),
	)
	return { status: res.status, body: (await res.json()) as T }
}

describe('org usage summary and timezone management', () => {
	it('returns defaults for an org without billing, auto-adopts detectedTimezone for admins, and preserves explicit UTC', async () => {
		const fx = await seedOrg({ role: 'owner' })
		const memberUser = await addMember({ orgId: fx.orgId, role: 'member' })

		// Member does not auto-adopt detectedTimezone and gets canManageTimezone: false.
		const memberApi = apiFor({ userId: memberUser.userId, mode: 'self', now: () => NOW })
		const memberSummary = await callJson<{
			organizationId: string
			mode: string
			balanceMicroUsd: number
			dailyCapMicroUsd: number | null
			markupBps: number
			voiceEnabled: boolean
			status: string
			timezone: string
			canManageTimezone: boolean
			todayStartMs: number
			todayOrgSpendMicroUsd: number
			todayByAgent: unknown[]
		}>(memberApi, 'GET', `/orgs/${fx.orgId}/usage?detectedTimezone=America/New_York`)
		expect(memberSummary).toEqual({
			status: 200,
			body: {
				organizationId: fx.orgId,
				mode: 'self',
				balanceMicroUsd: 0,
				dailyCapMicroUsd: null,
				markupBps: DEFAULT_MARKUP_BPS,
				voiceEnabled: true,
				status: 'active',
				timezone: 'UTC',
				canManageTimezone: false,
				todayStartMs: dayStart(NOW, 'UTC'),
				todayOrgSpendMicroUsd: 0,
				todayByAgent: [],
			},
		})

		// Owner adopts detectedTimezone when no org_billing row exists yet.
		const ownerApi = apiFor({ userId: fx.userId, now: () => NOW })
		const adopted = await callJson<{ timezone: string; canManageTimezone: boolean }>(
			ownerApi,
			'GET',
			`/orgs/${fx.orgId}/usage?detectedTimezone=America/New_York`,
		)
		expect(adopted.status).toBe(200)
		expect(adopted.body).toMatchObject({
			timezone: 'America/New_York',
			canManageTimezone: true,
		})

		// Subsequent detectedTimezone does not overwrite a non-UTC zone.
		const kept = await callJson<{ timezone: string }>(
			ownerApi,
			'GET',
			`/orgs/${fx.orgId}/usage?detectedTimezone=Asia/Tokyo`,
		)
		expect(kept.body.timezone).toBe('America/New_York')

		// Explicitly setting UTC stores Etc/UTC so future detectedTimezone will not overwrite it.
		const setUtc = await callJson<{ timezone: string }>(
			ownerApi,
			'PATCH',
			`/orgs/${fx.orgId}/usage/timezone`,
			{ timezone: 'UTC' },
		)
		expect(setUtc).toEqual({ status: 200, body: { timezone: 'UTC' } })
		const [billingRow] = await db
			.select({ timezone: orgBilling.timezone })
			.from(orgBilling)
			.where(eq(orgBilling.organizationId, fx.orgId))
		expect(billingRow?.timezone).toBe('Etc/UTC')

		const stillUtc = await callJson<{ timezone: string }>(
			ownerApi,
			'GET',
			`/orgs/${fx.orgId}/usage?detectedTimezone=America/Los_Angeles`,
		)
		expect(stillUtc.body.timezone).toBe('UTC')
	})

	it('updates a default UTC org_billing row when an admin sends detectedTimezone', async () => {
		const fx = await seedOrg({ role: 'owner', timezone: 'UTC' })
		const adminUser = await addMember({ orgId: fx.orgId, role: 'admin' })
		const adminApi = apiFor({ userId: adminUser.userId, now: () => NOW })

		const res = await callJson<{ timezone: string; canManageTimezone: boolean }>(
			adminApi,
			'GET',
			`/orgs/${fx.orgId}/usage?detectedTimezone=Asia/Tokyo`,
		)
		expect(res.status).toBe(200)
		expect(res.body).toMatchObject({ timezone: 'Asia/Tokyo', canManageTimezone: true })
	})

	it('aggregates today spend per agent sorted descending and ignores yesterday charges and grants', async () => {
		const fx = await seedOrg({ role: 'owner', timezone: 'America/New_York' })
		const busyId = await seedAgent(fx.orgId, 'Busy')
		const quietId = await seedAgent(fx.orgId, 'Quiet')

		await grant(db, {
			orgId: fx.orgId,
			ref: `grant:${fx.orgId}:1`,
			microUsd: 5_000_000,
			at: new Date(NOW - HOUR_MS),
		})
		// Before midnight EDT (03:30 UTC is 23:30 EDT the previous evening) -> excluded from today.
		await charge(db, {
			orgId: fx.orgId,
			ref: `${fx.orgId}:yesterday`,
			chargeMicroUsd: 900_000,
			baseMicroUsd: 720_000,
			meter: 'tokens',
			agentId: busyId,
			at: new Date(Date.UTC(2026, 6, 15, 3, 30)),
		})
		// Today's charges across named agents, deleted/missing agent id, and null agent id.
		await charge(db, {
			orgId: fx.orgId,
			ref: `${fx.orgId}:busy-1`,
			chargeMicroUsd: 300_000,
			baseMicroUsd: 240_000,
			meter: 'tokens',
			agentId: busyId,
			at: new Date(NOW - 2 * HOUR_MS),
		})
		await charge(db, {
			orgId: fx.orgId,
			ref: `${fx.orgId}:busy-2`,
			chargeMicroUsd: 200_000,
			baseMicroUsd: 160_000,
			meter: 'tokens',
			agentId: busyId,
			at: new Date(NOW - HOUR_MS),
		})
		await charge(db, {
			orgId: fx.orgId,
			ref: `${fx.orgId}:quiet-1`,
			chargeMicroUsd: 150_000,
			baseMicroUsd: 120_000,
			meter: 'tokens',
			agentId: quietId,
			at: new Date(NOW - HOUR_MS),
		})
		await charge(db, {
			orgId: fx.orgId,
			ref: `${fx.orgId}:ghost-1`,
			chargeMicroUsd: 75_000,
			baseMicroUsd: 60_000,
			meter: 'tokens',
			agentId: 'agent-deleted',
			at: new Date(NOW - HOUR_MS),
		})
		await charge(db, {
			orgId: fx.orgId,
			ref: `${fx.orgId}:null-agent`,
			chargeMicroUsd: 25_000,
			baseMicroUsd: 20_000,
			meter: 'web_search',
			at: new Date(NOW - HOUR_MS),
		})

		const api = apiFor({ userId: fx.userId, now: () => NOW })
		const summary = await callJson<{
			balanceMicroUsd: number
			todayStartMs: number
			todayOrgSpendMicroUsd: number
			todayByAgent: Array<{ agentId: string; agentName: string; spendMicroUsd: number }>
		}>(api, 'GET', `/orgs/${fx.orgId}/usage`)

		expect(summary.status).toBe(200)
		expect(summary.body.todayStartMs).toBe(dayStart(NOW, 'America/New_York'))
		expect(summary.body.todayOrgSpendMicroUsd).toBe(750_000)
		expect(summary.body.balanceMicroUsd).toBe(5_000_000 - 900_000 - 750_000)
		expect(summary.body.todayByAgent).toEqual([
			{ agentId: busyId, agentName: 'Busy', spendMicroUsd: 500_000 },
			{ agentId: quietId, agentName: 'Quiet', spendMicroUsd: 150_000 },
			{ agentId: 'agent-deleted', agentName: 'agent-deleted', spendMicroUsd: 75_000 },
			{ agentId: 'unknown', agentName: 'Unknown agent', spendMicroUsd: 25_000 },
		])
	})

	it('enforces timezone permissions and rejects invalid IANA timezones', async () => {
		const fx = await seedOrg({ role: 'owner' })
		const memberUser = await addMember({ orgId: fx.orgId, role: 'member' })
		const adminUser = await addMember({ orgId: fx.orgId, role: 'admin' })
		const otherOrg = await seedOrg({ role: 'owner' })

		const ownerApi = apiFor({ userId: fx.userId })
		const adminApi = apiFor({ userId: adminUser.userId })
		const memberApi = apiFor({ userId: memberUser.userId })
		const otherApi = apiFor({ userId: otherOrg.userId })

		expect(
			(
				await callJson(memberApi, 'PATCH', `/orgs/${fx.orgId}/usage/timezone`, {
					timezone: 'America/Chicago',
				})
			).status,
		).toBe(403)
		expect(
			(
				await callJson(otherApi, 'PATCH', `/orgs/${fx.orgId}/usage/timezone`, {
					timezone: 'America/Chicago',
				})
			).status,
		).toBe(403)
		expect(
			(
				await callJson(ownerApi, 'PATCH', `/orgs/${fx.orgId}/usage/timezone`, {
					timezone: 'Mars/Olympus',
				})
			).status,
		).toBe(400)
		expect(
			(await callJson(ownerApi, 'GET', `/orgs/${fx.orgId}/usage?detectedTimezone=Not/Real`)).status,
		).toBe(400)
		expect(
			await callJson(adminApi, 'PATCH', `/orgs/${fx.orgId}/usage/timezone`, {
				timezone: 'America/Chicago',
			}),
		).toEqual({ status: 200, body: { timezone: 'America/Chicago' } })
	})
})

describe('daily spend and paginated ledger entries', () => {
	it('buckets daily charges in org timezone, counts distinct turnsToday, and tracks lastActivityByAgent', async () => {
		const fx = await seedOrg({ role: 'owner', timezone: 'America/New_York' })
		const memberUser = await addMember({ orgId: fx.orgId, role: 'member' })
		const activeAgent = await seedAgent(fx.orgId, 'Active')
		const dormantAgent = await seedAgent(fx.orgId, 'Dormant')

		const oldTimestamp = NOW - 10 * DAY_MS
		const prevEvening = Date.UTC(2026, 6, 15, 3, 30)
		const todayStep1 = Date.UTC(2026, 6, 15, 12, 0)
		const todayStep2 = Date.UTC(2026, 6, 15, 12, 15)
		const todayTurn2 = Date.UTC(2026, 6, 15, 14, 0)

		// Outside 7-day spend window, but still recorded in lastActivityByAgent.
		await charge(db, {
			orgId: fx.orgId,
			ref: `${fx.orgId}:old`,
			chargeMicroUsd: 500_000,
			baseMicroUsd: 400_000,
			meter: 'tokens',
			agentId: dormantAgent,
			turnId: 'turn-old',
			at: new Date(oldTimestamp),
		})
		// Previous local calendar day in America/New_York (2026-07-14).
		await charge(db, {
			orgId: fx.orgId,
			ref: `${fx.orgId}:prev-eve`,
			chargeMicroUsd: 120_000,
			baseMicroUsd: 100_000,
			meter: 'tokens',
			agentId: activeAgent,
			turnId: 'turn-prev',
			at: new Date(prevEvening),
		})
		// Two steps in the same turn today + one step in a second turn today -> turnsToday === 2.
		await charge(db, {
			orgId: fx.orgId,
			ref: `${fx.orgId}:t1-s1`,
			chargeMicroUsd: 40_000,
			baseMicroUsd: 32_000,
			meter: 'tokens',
			agentId: activeAgent,
			turnId: 'turn-1',
			step: 1,
			at: new Date(todayStep1),
		})
		await charge(db, {
			orgId: fx.orgId,
			ref: `${fx.orgId}:t1-s2`,
			chargeMicroUsd: 60_000,
			baseMicroUsd: 48_000,
			meter: 'tokens',
			agentId: activeAgent,
			turnId: 'turn-1',
			step: 2,
			at: new Date(todayStep2),
		})
		await charge(db, {
			orgId: fx.orgId,
			ref: `${fx.orgId}:t2-s1`,
			chargeMicroUsd: 100_000,
			baseMicroUsd: 80_000,
			meter: 'tokens',
			agentId: activeAgent,
			turnId: 'turn-2',
			step: 1,
			at: new Date(todayTurn2),
		})
		// Grants do not count toward spend or turnsToday.
		await grant(db, {
			orgId: fx.orgId,
			ref: `grant:${fx.orgId}:daily`,
			microUsd: 2_000_000,
			at: new Date(todayTurn2),
		})

		const memberApi = apiFor({ userId: memberUser.userId, now: () => NOW })
		const res = await callJson<{
			timeZone: string
			days: Array<{ date: string; spendMicroUsd: number }>
			turnsToday: number
			lastActivityByAgent: Record<string, number>
		}>(memberApi, 'GET', `/orgs/${fx.orgId}/usage/daily?days=7`)

		expect(res.status).toBe(200)
		expect(res.body.timeZone).toBe('America/New_York')
		expect(res.body.days).toHaveLength(7)
		expect(res.body.days.filter((d) => d.spendMicroUsd > 0)).toEqual([
			{ date: '2026-07-14', spendMicroUsd: 120_000 },
			{ date: '2026-07-15', spendMicroUsd: 200_000 },
		])
		expect(res.body.turnsToday).toBe(2)
		expect(res.body.lastActivityByAgent).toEqual({
			[dormantAgent]: oldTimestamp,
			[activeAgent]: todayTurn2,
		})

		// Query validation rejects out-of-range days.
		expect((await callJson(memberApi, 'GET', `/orgs/${fx.orgId}/usage/daily?days=0`)).status).toBe(
			400,
		)
		expect((await callJson(memberApi, 'GET', `/orgs/${fx.orgId}/usage/daily?days=91`)).status).toBe(
			400,
		)
	})

	it('paginates ledger entries newest first, resolves agent names, and isolates orgs', async () => {
		const fx = await seedOrg({ role: 'owner' })
		const otherOrg = await seedOrg({ role: 'owner' })
		const agentId = await seedAgent(fx.orgId, 'Helper')

		const t1 = NOW - 3 * HOUR_MS
		const t2 = NOW - 2 * HOUR_MS
		const t3 = NOW - HOUR_MS

		await grant(db, {
			orgId: fx.orgId,
			ref: `grant:${fx.orgId}:p1`,
			microUsd: 1_000_000,
			at: new Date(t1),
		})
		await charge(db, {
			orgId: fx.orgId,
			ref: `${fx.orgId}:p2`,
			chargeMicroUsd: 100_000,
			baseMicroUsd: 80_000,
			meter: 'tokens',
			agentId,
			model: 'openai/chat-1',
			at: new Date(t2),
		})
		await charge(db, {
			orgId: fx.orgId,
			ref: `${fx.orgId}:p3`,
			chargeMicroUsd: 50_000,
			baseMicroUsd: 40_000,
			meter: 'web_search',
			agentId: 'removed-agent',
			at: new Date(t3),
		})
		// Other org entry must never leak into fx.orgId's ledger.
		await grant(db, {
			orgId: otherOrg.orgId,
			ref: `grant:${otherOrg.orgId}:isolated`,
			microUsd: 9_000_000,
			at: new Date(NOW),
		})

		const api = apiFor({ userId: fx.userId, now: () => NOW })
		const page0 = await callJson<{
			items: Array<{
				ref: string
				kind: string
				microUsd: number
				agentName: string | null
				at: number
			}>
			total: number
			page: number
			pageSize: number
		}>(api, 'GET', `/orgs/${fx.orgId}/usage/ledger?page=0&pageSize=2`)

		expect(page0.status).toBe(200)
		expect(page0.body.total).toBe(3)
		expect(page0.body.page).toBe(0)
		expect(page0.body.pageSize).toBe(2)
		expect(page0.body.items).toMatchObject([
			{
				ref: `${fx.orgId}:p3`,
				kind: 'charge',
				microUsd: -50_000,
				agentName: 'removed-agent',
				at: t3,
			},
			{ ref: `${fx.orgId}:p2`, kind: 'charge', microUsd: -100_000, agentName: 'Helper', at: t2 },
		])

		const page1 = await callJson<{
			items: Array<{
				ref: string
				kind: string
				microUsd: number
				agentName: string | null
				at: number
			}>
			total: number
			page: number
			pageSize: number
		}>(api, 'GET', `/orgs/${fx.orgId}/usage/ledger?page=1&pageSize=2`)

		expect(page1.status).toBe(200)
		expect(page1.body.items).toMatchObject([
			{ ref: `grant:${fx.orgId}:p1`, kind: 'grant', microUsd: 1_000_000, agentName: null, at: t1 },
		])

		// Invalid pagination params return 400; non-members get 403.
		expect((await callJson(api, 'GET', `/orgs/${fx.orgId}/usage/ledger?page=-1`)).status).toBe(400)
		expect((await callJson(api, 'GET', `/orgs/${fx.orgId}/usage/ledger?pageSize=101`)).status).toBe(
			400,
		)
		const otherApi = apiFor({ userId: otherOrg.userId })
		expect((await callJson(otherApi, 'GET', `/orgs/${fx.orgId}/usage/ledger`)).status).toBe(403)

		// Default UTC org daily spend buckets accurately without Intl round-trips.
		const utcDaily = await callJson<{
			timeZone: string
			days: Array<{ date: string; spendMicroUsd: number }>
		}>(api, 'GET', `/orgs/${fx.orgId}/usage/daily?days=3`)
		expect(utcDaily.status).toBe(200)
		expect(utcDaily.body.timeZone).toBe('UTC')
		expect(utcDaily.body.days.find((d) => d.date === '2026-07-15')?.spendMicroUsd).toBe(150_000)
	})
})

describe('platform admin operations', () => {
	it('enforces 401 for unauthenticated callers and 403 for non-admin users across all admin routes', async () => {
		const fx = await seedOrg({ role: 'owner' })
		const anonApi = apiFor({ userId: null })
		const nonAdminApi = apiFor({ userId: fx.userId, isPlatformAdmin: false })

		const calls: Array<[string, string, Record<string, unknown> | undefined]> = [
			['GET', '/admin/orgs', undefined],
			['GET', '/admin/reconcile-runs', undefined],
			['POST', `/admin/orgs/${fx.orgId}/grant`, { amountUsd: '10' }],
			['PATCH', `/admin/orgs/${fx.orgId}/caps`, { dailyCapUsd: '5', markupBps: 12_500 }],
			['PATCH', `/admin/orgs/${fx.orgId}/status`, { suspended: true }],
			['PATCH', `/admin/orgs/${fx.orgId}/voice`, { enabled: false }],
		]

		for (const [method, path, body] of calls) {
			expect((await callJson(anonApi, method, path, body)).status, `anon ${method} ${path}`).toBe(
				401,
			)
			expect(
				await callJson(nonAdminApi, method, path, body),
				`non-admin ${method} ${path}`,
			).toEqual({
				status: 403,
				body: { error: 'FORBIDDEN', message: 'Platform admins only.' },
			})
		}
	})

	it('grants credits idempotently, updates caps/status/voice, and validates admin inputs', async () => {
		const adminFx = await seedOrg({ role: 'owner', name: 'Admin Org' })
		const target = await seedOrg({ role: 'owner', name: 'Target Org' })
		const adminApi = apiFor({ userId: adminFx.userId, isPlatformAdmin: true })

		// Grant credits with idempotency ref: second call with same ref is a no-op.
		const ref = `grant:idem-${crypto.randomUUID()}`
		const grant1 = await callJson<{ posted: boolean; microUsd: number; ref: string }>(
			adminApi,
			'POST',
			`/admin/orgs/${target.orgId}/grant`,
			{ amountUsd: '12.50', ref },
		)
		expect(grant1).toEqual({
			status: 200,
			body: { posted: true, microUsd: 12_500_000, ref },
		})

		const grant2 = await callJson<{ posted: boolean; microUsd: number; ref: string }>(
			adminApi,
			'POST',
			`/admin/orgs/${target.orgId}/grant`,
			{ amountUsd: '12.50', ref },
		)
		expect(grant2).toEqual({
			status: 200,
			body: { posted: false, microUsd: 12_500_000, ref },
		})

		// Auto-generated grant ref starts with "grant:".
		const grantAuto = await callJson<{ posted: boolean; microUsd: number; ref: string }>(
			adminApi,
			'POST',
			`/admin/orgs/${target.orgId}/grant`,
			{ amountUsd: '2.5' },
		)
		expect(grantAuto.status).toBe(200)
		expect(grantAuto.body.posted).toBe(true)
		expect(grantAuto.body.microUsd).toBe(2_500_000)
		expect(grantAuto.body.ref).toMatch(/^grant:/)

		// Grant validation errors.
		for (const badBody of [
			{ amountUsd: '0' },
			{ amountUsd: '-5' },
			{ amountUsd: 'abc' },
			{ amountUsd: '1.1234567' },
			{ amountUsd: '5', ref: 'bad-prefix' },
		]) {
			expect(
				(await callJson(adminApi, 'POST', `/admin/orgs/${target.orgId}/grant`, badBody)).status,
			).toBe(400)
		}

		// Caps: set positive cap, set zero cap, clear via empty string and null, reject negative/low markup.
		expect(
			await callJson(adminApi, 'PATCH', `/admin/orgs/${target.orgId}/caps`, {
				dailyCapUsd: '25.5',
				markupBps: 15_000,
			}),
		).toEqual({
			status: 200,
			body: { ok: true, dailyCapMicroUsd: 25_500_000, markupBps: 15_000 },
		})
		expect(
			await callJson(adminApi, 'PATCH', `/admin/orgs/${target.orgId}/caps`, {
				dailyCapUsd: '0',
				markupBps: 10_000,
			}),
		).toEqual({
			status: 200,
			body: { ok: true, dailyCapMicroUsd: 0, markupBps: 10_000 },
		})
		expect(
			await callJson(adminApi, 'PATCH', `/admin/orgs/${target.orgId}/caps`, {
				dailyCapUsd: '',
				markupBps: 12_500,
			}),
		).toEqual({
			status: 200,
			body: { ok: true, dailyCapMicroUsd: null, markupBps: 12_500 },
		})
		expect(
			await callJson(adminApi, 'PATCH', `/admin/orgs/${target.orgId}/caps`, {
				dailyCapUsd: null,
				markupBps: 12_000,
			}),
		).toEqual({
			status: 200,
			body: { ok: true, dailyCapMicroUsd: null, markupBps: 12_000 },
		})
		expect(
			await callJson(adminApi, 'PATCH', `/admin/orgs/${target.orgId}/caps`, {
				dailyCapUsd: '-1',
				markupBps: 12_500,
			}),
		).toEqual({
			status: 400,
			body: { error: 'BAD_REQUEST', message: 'Daily cap must not be negative.' },
		})
		expect(
			(
				await callJson(adminApi, 'PATCH', `/admin/orgs/${target.orgId}/caps`, {
					dailyCapUsd: '10',
					markupBps: 9_999,
				})
			).status,
		).toBe(400)

		// Suspend and unsuspend.
		expect(
			await callJson(adminApi, 'PATCH', `/admin/orgs/${target.orgId}/status`, { suspended: true }),
		).toEqual({ status: 200, body: { ok: true, status: 'suspended' } })
		expect(
			await callJson(adminApi, 'PATCH', `/admin/orgs/${target.orgId}/status`, { suspended: false }),
		).toEqual({ status: 200, body: { ok: true, status: 'active' } })

		// Toggle voice off and back on.
		expect(
			await callJson(adminApi, 'PATCH', `/admin/orgs/${target.orgId}/voice`, { enabled: false }),
		).toEqual({ status: 200, body: { ok: true, voiceEnabled: false } })
		expect(
			await callJson(adminApi, 'PATCH', `/admin/orgs/${target.orgId}/voice`, { enabled: true }),
		).toEqual({ status: 200, body: { ok: true, voiceEnabled: true } })

		// Confirm total balance reflects only the two posted grants (12.50 + 2.50 = 15.00 USD).
		const [billing] = await db
			.select()
			.from(orgBilling)
			.where(eq(orgBilling.organizationId, target.orgId))
		expect(billing).toMatchObject({
			balanceMicroUsd: 15_000_000,
			dailyCapMicroUsd: null,
			markupBps: 12_000,
			status: 'active',
			voiceEnabled: true,
		})
	})

	it('lists organizations with billing defaults and lists recent reconcile runs newest first', async () => {
		const adminFx = await seedOrg({ role: 'owner', name: 'Platform Admin Org' })
		const olderCreatedAt = new Date(Date.UTC(2026, 4, 1))
		const newerCreatedAt = new Date(Date.UTC(2026, 4, 2))
		const olderOrg = await seedOrg({ name: 'Older Co', createdAt: olderCreatedAt })
		const newerOrg = await seedOrg({ name: 'Newer Co', createdAt: newerCreatedAt })

		const adminApi = apiFor({ userId: adminFx.userId, isPlatformAdmin: true })
		await callJson(adminApi, 'POST', `/admin/orgs/${newerOrg.orgId}/grant`, { amountUsd: '8' })
		await callJson(adminApi, 'PATCH', `/admin/orgs/${newerOrg.orgId}/caps`, {
			dailyCapUsd: '3',
			markupBps: 14_000,
		})
		await callJson(adminApi, 'PATCH', `/admin/orgs/${newerOrg.orgId}/status`, { suspended: true })
		await callJson(adminApi, 'PATCH', `/admin/orgs/${newerOrg.orgId}/voice`, { enabled: false })

		const orgsRes = await callJson<
			Array<{
				id: string
				name: string
				slug: string
				createdAt: number
				balanceMicroUsd: number
				dailyCapMicroUsd: number | null
				markupBps: number
				voiceEnabled: boolean
				status: 'active' | 'suspended'
			}>
		>(adminApi, 'GET', '/admin/orgs')
		expect(orgsRes.status).toBe(200)

		const newerIdx = orgsRes.body.findIndex((o) => o.id === newerOrg.orgId)
		const olderIdx = orgsRes.body.findIndex((o) => o.id === olderOrg.orgId)
		expect(newerIdx).toBeGreaterThanOrEqual(0)
		expect(olderIdx).toBeGreaterThan(newerIdx)
		expect(orgsRes.body[newerIdx]).toEqual({
			id: newerOrg.orgId,
			name: 'Newer Co',
			slug: newerOrg.orgId,
			createdAt: newerCreatedAt.getTime(),
			balanceMicroUsd: 8_000_000,
			dailyCapMicroUsd: 3_000_000,
			markupBps: 14_000,
			voiceEnabled: false,
			status: 'suspended',
		})
		expect(orgsRes.body[olderIdx]).toEqual({
			id: olderOrg.orgId,
			name: 'Older Co',
			slug: olderOrg.orgId,
			createdAt: olderCreatedAt.getTime(),
			balanceMicroUsd: 0,
			dailyCapMicroUsd: null,
			markupBps: DEFAULT_MARKUP_BPS,
			voiceEnabled: true,
			status: 'active',
		})

		// Seed two reconcile runs and verify newest-first ordering and joined org names.
		const run1Id = `rec-${crypto.randomUUID()}`
		const run2Id = `rec-${crypto.randomUUID()}`
		const w1Start = Date.UTC(2026, 6, 14, 0)
		const w1End = Date.UTC(2026, 6, 14, 1)
		const w2Start = Date.UTC(2026, 6, 15, 0)
		const w2End = Date.UTC(2026, 6, 15, 1)

		await db.insert(reconcileRuns).values([
			{
				id: run1Id,
				windowStart: new Date(w1Start),
				windowEnd: new Date(w1End),
				organizationId: olderOrg.orgId,
				ledgerBaseMicroUsd: 100_000,
				gatewayMicroUsd: 100_000,
				gatewayChecked: true,
				balanceDriftMicroUsd: 0,
				status: 'ok',
				at: new Date(w1End + 1_000),
			},
			{
				id: run2Id,
				windowStart: new Date(w2Start),
				windowEnd: new Date(w2End),
				organizationId: newerOrg.orgId,
				ledgerBaseMicroUsd: 250_000,
				gatewayMicroUsd: 0,
				gatewayChecked: false,
				balanceDriftMicroUsd: 500,
				status: 'drift',
				at: new Date(w2End + 1_000),
			},
		])

		const runsRes = await callJson<
			Array<{
				id: string
				windowStart: number
				windowEnd: number
				organizationId: string
				organizationName: string
				ledgerBaseMicroUsd: number
				gatewayMicroUsd: number | null
				gatewayChecked: boolean
				balanceDriftMicroUsd: number
				status: 'ok' | 'drift'
				at: number
			}>
		>(adminApi, 'GET', '/admin/reconcile-runs')
		expect(runsRes.status).toBe(200)

		const idx2 = runsRes.body.findIndex((r) => r.id === run2Id)
		const idx1 = runsRes.body.findIndex((r) => r.id === run1Id)
		expect(idx2).toBeGreaterThanOrEqual(0)
		expect(idx1).toBeGreaterThan(idx2)
		expect(runsRes.body[idx2]).toEqual({
			id: run2Id,
			windowStart: w2Start,
			windowEnd: w2End,
			organizationId: newerOrg.orgId,
			organizationName: 'Newer Co',
			ledgerBaseMicroUsd: 250_000,
			gatewayMicroUsd: 0,
			gatewayChecked: false,
			balanceDriftMicroUsd: 500,
			status: 'drift',
			at: w2End + 1_000,
		})
		expect(runsRes.body[idx1]).toEqual({
			id: run1Id,
			windowStart: w1Start,
			windowEnd: w1End,
			organizationId: olderOrg.orgId,
			organizationName: 'Older Co',
			ledgerBaseMicroUsd: 100_000,
			gatewayMicroUsd: 100_000,
			gatewayChecked: true,
			balanceDriftMicroUsd: 0,
			status: 'ok',
			at: w1End + 1_000,
		})
	})
})
