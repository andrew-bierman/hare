import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { treaty } from '@elysiajs/eden'
import {
	type Api,
	getDailySpendOp,
	getUsageSummaryOp,
	grantCreditsOp,
	invoke,
	listAdminOrgsOp,
	listAdminReconcileRunsOp,
	listLedgerEntriesOp,
	OperationError,
	type Principal,
	setOrgCapsOp,
	setOrgSuspendedOp,
	setOrgTimezoneOp,
	setOrgVoiceOp,
} from '@hare/core'
import { charge, createDb } from '@hare/data'
import { agents, ledgerEntries, orgBilling, reconcileRuns } from '@hare/data/schema'
import { formatMicroUsd, microUsdToUsd, usdToMicroUsd } from '@hare/kit/browser'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { EDEN_TREATY_OPTIONS, unwrap } from '../src/lib/api-client'
import { getApi } from '../src/lib/api.server'
import { requireMember } from '../src/lib/auth-guards'
import { issueConnectToken } from '../src/lib/connect-token'
import { auth, signUp } from './helpers'

const db = createDb(env.DB)
const BASE = 'https://hare.test'

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

function asPrincipal(
	user: { id: string; name: string; email: string; image?: string | null },
	isAdmin = false,
): Principal {
	return {
		user: { id: user.id, name: user.name, email: user.email, image: user.image ?? null },
		isPlatformAdmin: async () => isAdmin,
	}
}

async function setupUser(email: string, extra: Record<string, unknown> = {}) {
	const user = await signUp(email, extra)
	const { organizationId } = await requireMember({ auth, headers: user.headers })
	const principal = asPrincipal(user.user, extra.role === 'admin')
	return { ...user, organizationId, principal }
}

describe('micro-USD formatting', () => {
	it('formats integer micro-USD with enough precision to avoid hiding small charges', () => {
		expect(formatMicroUsd(0)).toBe('$0.000000')
		expect(formatMicroUsd(250)).toBe('$0.0002')
		expect(formatMicroUsd(1_234)).toBe('$0.0012')
		expect(formatMicroUsd(1_234_567)).toBe('$1.23')
		expect(formatMicroUsd(-250)).toBe('-$0.0002')
		expect(formatMicroUsd(-1_234_567)).toBe('-$1.23')
		expect(microUsdToUsd(250)).toBe('0.00025')
		expect(microUsdToUsd(1_234_567)).toBe('1.234567')
		expect(usdToMicroUsd('1.234567')).toBe(1_234_567)
	})
})

describe('admin and usage authorization', () => {
	it('returns FORBIDDEN on every admin operation for non-admins', async () => {
		const plain = await setupUser('non-admin@example.com')

		await expect(invoke(listAdminOrgsOp, { db }, plain.principal, undefined)).rejects.toMatchObject(
			{ httpStatus: 403 },
		)
		await expect(
			invoke(listAdminReconcileRunsOp, { db }, plain.principal, undefined),
		).rejects.toMatchObject({ httpStatus: 403 })
		await expect(
			invoke(grantCreditsOp, { db }, plain.principal, {
				orgId: plain.organizationId,
				amountUsd: '5',
			}),
		).rejects.toMatchObject({ httpStatus: 403 })
		await expect(
			invoke(setOrgCapsOp, { db }, plain.principal, {
				orgId: plain.organizationId,
				dailyCapUsd: '10',
				markupBps: 12_500,
			}),
		).rejects.toMatchObject({ httpStatus: 403 })
		await expect(
			invoke(setOrgSuspendedOp, { db }, plain.principal, {
				orgId: plain.organizationId,
				suspended: true,
			}),
		).rejects.toMatchObject({ httpStatus: 403 })
		await expect(
			invoke(setOrgVoiceOp, { db }, plain.principal, {
				orgId: plain.organizationId,
				enabled: true,
			}),
		).rejects.toMatchObject({ httpStatus: 403 })
	})

	it('returns UNAUTHORIZED for signed-out callers on every operation', async () => {
		const orgId = 'any-org'
		for (const call of [
			() => invoke(listAdminOrgsOp, { db }, null, undefined),
			() => invoke(listAdminReconcileRunsOp, { db }, null, undefined),
			() => invoke(grantCreditsOp, { db }, null, { orgId, amountUsd: '5' }),
			() => invoke(setOrgCapsOp, { db }, null, { orgId, dailyCapUsd: '10', markupBps: 12_500 }),
			() => invoke(setOrgSuspendedOp, { db }, null, { orgId, suspended: true }),
			() => invoke(setOrgVoiceOp, { db }, null, { orgId, enabled: true }),
			() => invoke(getUsageSummaryOp, { db }, null, {}, orgId),
			() => invoke(setOrgTimezoneOp, { db }, null, { timezone: 'UTC' }, orgId),
			() => invoke(getDailySpendOp, { db }, null, {}, orgId),
			() => invoke(listLedgerEntriesOp, { db }, null, { page: 0, pageSize: 25 }, orgId),
		]) {
			await expect(call()).rejects.toMatchObject({ httpStatus: 401 })
		}
	})

	it('returns FORBIDDEN for non-members on org usage operations and for members on setOrgTimezone', async () => {
		const owner = await setupUser('usage-auth-owner@example.com')
		const outsider = await setupUser('usage-auth-outsider@example.com')
		const memberUser = await signUp('usage-auth-member@example.com')
		await auth.api.addMember({
			body: { organizationId: owner.organizationId, userId: memberUser.user.id, role: 'member' },
		})
		const memberPrincipal = asPrincipal(memberUser.user, false)

		for (const call of [
			() => invoke(getUsageSummaryOp, { db }, outsider.principal, {}, owner.organizationId),
			() =>
				invoke(
					setOrgTimezoneOp,
					{ db },
					outsider.principal,
					{ timezone: 'Asia/Tokyo' },
					owner.organizationId,
				),
			() => invoke(getDailySpendOp, { db }, outsider.principal, {}, owner.organizationId),
			() =>
				invoke(
					listLedgerEntriesOp,
					{ db },
					outsider.principal,
					{ page: 0, pageSize: 25 },
					owner.organizationId,
				),
		]) {
			await expect(call()).rejects.toMatchObject({ httpStatus: 403 })
		}

		// Members can read usage, daily spend, and ledger, but cannot update org timezone.
		expect(
			(await invoke(getUsageSummaryOp, { db }, memberPrincipal, {}, owner.organizationId))
				.canManageTimezone,
		).toBe(false)
		expect(
			(await invoke(getDailySpendOp, { db }, memberPrincipal, {}, owner.organizationId)).days,
		).toHaveLength(30)
		expect(
			(
				await invoke(
					listLedgerEntriesOp,
					{ db },
					memberPrincipal,
					{ page: 0, pageSize: 10 },
					owner.organizationId,
				)
			).page,
		).toBe(0)
		await expect(
			invoke(
				setOrgTimezoneOp,
				{ db },
				memberPrincipal,
				{ timezone: 'Asia/Tokyo' },
				owner.organizationId,
			),
		).rejects.toMatchObject({ httpStatus: 403 })
	})

	it('serves /api/v1/admin/me safely without throwing for signed-out or non-admin callers', async () => {
		const signedOut = await exports.default.fetch(`${BASE}/api/v1/admin/me`)
		expect(signedOut.status).toBe(200)
		expect(await signedOut.json()).toEqual({ isPlatformAdmin: false })

		const plain = await setupUser('admin-me-plain@example.com')
		const plainRes = await exports.default.fetch(`${BASE}/api/v1/admin/me`, {
			headers: plain.headers,
		})
		expect(plainRes.status).toBe(200)
		expect(await plainRes.json()).toEqual({ isPlatformAdmin: false })

		const admin = await setupUser('admin-me-admin@example.com', { role: 'admin' })
		const adminRes = await exports.default.fetch(`${BASE}/api/v1/admin/me`, {
			headers: admin.headers,
		})
		expect(adminRes.status).toBe(200)
		expect(await adminRes.json()).toEqual({ isPlatformAdmin: true })
	})
})

describe('admin operations', () => {
	it('grants credits once per ref, writes a ledger entry, and moves the balance', async () => {
		const admin = await setupUser('admin-grant@example.com', { role: 'admin' })
		const target = await setupUser('target-grant@example.com')

		const ref = `grant:${crypto.randomUUID()}`

		const first = await invoke(grantCreditsOp, { db }, admin.principal, {
			orgId: target.organizationId,
			amountUsd: '12.50',
			ref,
		})
		expect(first).toEqual({ posted: true, microUsd: 12_500_000, ref })

		// Replaying the same ref is idempotent.
		const second = await invoke(grantCreditsOp, { db }, admin.principal, {
			orgId: target.organizationId,
			amountUsd: '12.50',
			ref,
		})
		expect(second.posted).toBe(false)

		// Zero or invalid USD amounts fail with OperationError BAD_REQUEST.
		await expect(
			invoke(grantCreditsOp, { db }, admin.principal, {
				orgId: target.organizationId,
				amountUsd: '0',
			}),
		).rejects.toBeInstanceOf(OperationError)
		await expect(
			invoke(grantCreditsOp, { db }, admin.principal, {
				orgId: target.organizationId,
				amountUsd: 'not-a-number',
			}),
		).rejects.toMatchObject({ httpStatus: 400 })

		const [billing] = await db
			.select()
			.from(orgBilling)
			.where(eq(orgBilling.organizationId, target.organizationId))
		expect(billing?.balanceMicroUsd).toBe(12_500_000)

		const entries = await db
			.select()
			.from(ledgerEntries)
			.where(eq(ledgerEntries.organizationId, target.organizationId))
		expect(entries).toHaveLength(1)
		expect(entries[0]).toMatchObject({
			kind: 'grant',
			microUsd: 12_500_000,
			ref,
			createdBy: admin.user.id,
		})
	})

	it('updates caps/markup, toggles voice, and lists reconcile runs', async () => {
		const admin = await setupUser('admin-ops@example.com', { role: 'admin' })
		const target = await setupUser('target-ops@example.com')

		const capsRes = await invoke(setOrgCapsOp, { db }, admin.principal, {
			orgId: target.organizationId,
			dailyCapUsd: '25.00',
			markupBps: 15_000,
		})
		expect(capsRes).toEqual({ ok: true, dailyCapMicroUsd: 25_000_000, markupBps: 15_000 })

		const voiceRes = await invoke(setOrgVoiceOp, { db }, admin.principal, {
			orgId: target.organizationId,
			enabled: false,
		})
		expect(voiceRes).toEqual({ ok: true, voiceEnabled: false })

		const orgs = await invoke(listAdminOrgsOp, { db }, admin.principal, undefined)
		const row = orgs.find((o) => o.id === target.organizationId)
		expect(row).toMatchObject({
			dailyCapMicroUsd: 25_000_000,
			markupBps: 15_000,
			voiceEnabled: false,
			status: 'active',
		})

		// Clearing the daily cap sets it to null.
		await invoke(setOrgCapsOp, { db }, admin.principal, {
			orgId: target.organizationId,
			dailyCapUsd: null,
			markupBps: 12_500,
		})
		const [billing] = await db
			.select()
			.from(orgBilling)
			.where(eq(orgBilling.organizationId, target.organizationId))
		expect(billing?.dailyCapMicroUsd).toBeNull()
		expect(billing?.markupBps).toBe(12_500)

		await db.insert(reconcileRuns).values({
			id: `rec_${crypto.randomUUID()}`,
			windowStart: new Date('2026-12-21T00:00:00Z'),
			windowEnd: new Date('2026-12-21T01:00:00Z'),
			organizationId: target.organizationId,
			ledgerBaseMicroUsd: 50_000,
			gatewayMicroUsd: 55_000,
			gatewayChecked: true,
			balanceDriftMicroUsd: 0,
			status: 'drift',
		})
		const runs = await invoke(listAdminReconcileRunsOp, { db }, admin.principal, undefined)
		expect(
			runs.some((r) => r.organizationId === target.organizationId && r.status === 'drift'),
		).toBe(true)
	})

	it('suspends an org and blocks connectToken until unsuspended', async () => {
		const admin = await setupUser('admin-suspend@example.com', { role: 'admin' })
		const target = await setupUser('target-suspend@example.com')

		const agentId = `agent_${crypto.randomUUID()}`
		await db.insert(agents).values({
			id: agentId,
			organizationId: target.organizationId,
			name: 'Helper',
			templateId: 'assistant',
		})
		await invoke(grantCreditsOp, { db }, admin.principal, {
			orgId: target.organizationId,
			amountUsd: '5',
		})

		// Active org gets a connect token.
		const tokenBefore = await issueConnectToken({
			auth,
			headers: target.headers,
			db,
			agentId,
		})
		expect(tokenBefore.token).toBeTruthy()

		// Suspended org is blocked.
		const suspended = await invoke(setOrgSuspendedOp, { db }, admin.principal, {
			orgId: target.organizationId,
			suspended: true,
		})
		expect(suspended).toEqual({ ok: true, status: 'suspended' })
		await expect(
			issueConnectToken({ auth, headers: target.headers, db, agentId }),
		).rejects.toMatchObject({ statusCode: 403 })

		// Unsuspended org works again.
		const restored = await invoke(setOrgSuspendedOp, { db }, admin.principal, {
			orgId: target.organizationId,
			suspended: false,
		})
		expect(restored).toEqual({ ok: true, status: 'active' })
		const tokenAfter = await issueConnectToken({
			auth,
			headers: target.headers,
			db,
			agentId,
		})
		expect(tokenAfter.token).toBeTruthy()
	})
})

describe('usage scoping, daily spend, and pagination', () => {
	it('scopes summary, daily spend, and ledger entries strictly to the active org', async () => {
		const admin = await setupUser('admin-scope@example.com', { role: 'admin' })
		const orgA = await setupUser('org-a@example.com')
		const orgB = await setupUser('org-b@example.com')

		const agentA = `agent_${crypto.randomUUID()}`
		const agentB = `agent_${crypto.randomUUID()}`
		await db.insert(agents).values([
			{ id: agentA, organizationId: orgA.organizationId, name: 'Alpha', templateId: 'assistant' },
			{ id: agentB, organizationId: orgB.organizationId, name: 'Beta', templateId: 'assistant' },
		])

		await invoke(grantCreditsOp, { db }, admin.principal, {
			orgId: orgA.organizationId,
			amountUsd: '10',
		})
		await invoke(grantCreditsOp, { db }, admin.principal, {
			orgId: orgB.organizationId,
			amountUsd: '20',
		})

		const now = Date.now()
		await charge(db, {
			orgId: orgA.organizationId,
			ref: `${orgA.organizationId}:t1:0:tokens`,
			chargeMicroUsd: 1_250,
			baseMicroUsd: 1_000,
			meter: 'tokens',
			agentId: agentA,
			turnId: 'turn-1',
			model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
			fallback: true,
			at: new Date(now),
		})
		await charge(db, {
			orgId: orgB.organizationId,
			ref: `${orgB.organizationId}:t2:0:tokens`,
			chargeMicroUsd: 9_000,
			baseMicroUsd: 7_200,
			meter: 'tokens',
			agentId: agentB,
			turnId: 'turn-2',
			model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
			at: new Date(now),
		})

		const summaryA = await invoke(
			getUsageSummaryOp,
			{ db, now: () => now },
			orgA.principal,
			{},
			orgA.organizationId,
		)
		expect(summaryA.organizationId).toBe(orgA.organizationId)
		expect(summaryA.balanceMicroUsd).toBe(10_000_000 - 1_250)
		expect(summaryA.todayOrgSpendMicroUsd).toBe(1_250)
		expect(summaryA.todayByAgent).toEqual([
			{ agentId: agentA, agentName: 'Alpha', spendMicroUsd: 1_250 },
		])

		const dailyA = await invoke(
			getDailySpendOp,
			{ db, now: () => now },
			orgA.principal,
			{ days: 7 },
			orgA.organizationId,
		)
		expect(dailyA.days).toHaveLength(7)
		expect(dailyA.days.at(-1)?.spendMicroUsd).toBe(1_250)
		expect(dailyA.turnsToday).toBe(1)
		expect(dailyA.lastActivityByAgent[agentA]).toBe(now)
		expect(dailyA.lastActivityByAgent[agentB]).toBeUndefined()

		const pageA = await invoke(
			listLedgerEntriesOp,
			{ db },
			orgA.principal,
			{ page: 0, pageSize: 10 },
			orgA.organizationId,
		)
		expect(pageA.total).toBe(2) // 1 grant + 1 charge
		expect(pageA.items.every((i) => i.agentId === null || i.agentId === agentA)).toBe(true)
		const chargeRow = pageA.items.find((i) => i.kind === 'charge')
		expect(chargeRow).toMatchObject({
			agentName: 'Alpha',
			meter: 'tokens',
			fallback: true,
			baseMicroUsd: 1_000,
			microUsd: -1_250,
			credential: 'credits',
			costSource: 'catalog',
		})
	})

	it('scopes usage summary to the org timezone and auto-detects from default UTC', async () => {
		const org = await setupUser('tz-owner@example.com')
		const ny = 'America/New_York'
		// 2026-03-09T03:30:00Z is 2026-03-08 23:30 EDT; NY midnight was 2026-03-08T05:00:00Z.
		const now = Date.parse('2026-03-09T03:30:00Z')
		await charge(db, {
			orgId: org.organizationId,
			ref: `${org.organizationId}:before-ny:0:tokens`,
			chargeMicroUsd: 400,
			baseMicroUsd: 320,
			meter: 'tokens',
			at: new Date('2026-03-08T04:59:59Z'),
		})
		await charge(db, {
			orgId: org.organizationId,
			ref: `${org.organizationId}:after-ny:0:tokens`,
			chargeMicroUsd: 600,
			baseMicroUsd: 480,
			meter: 'tokens',
			at: new Date('2026-03-08T05:00:00Z'),
		})

		// First load with detectedTimezone adopts NY for the owner when org timezone is still UTC.
		const detected = await invoke(
			getUsageSummaryOp,
			{ db, now: () => now },
			org.principal,
			{ detectedTimezone: ny },
			org.organizationId,
		)
		expect(detected.timezone).toBe(ny)
		expect(detected.canManageTimezone).toBe(true)
		expect(detected.todayStartMs).toBe(Date.parse('2026-03-08T05:00:00Z'))
		expect(detected.todayOrgSpendMicroUsd).toBe(600)

		// Explicit change to Tokyo is not overwritten by a subsequent detectedTimezone load.
		await invoke(
			setOrgTimezoneOp,
			{ db },
			org.principal,
			{ timezone: 'Asia/Tokyo' },
			org.organizationId,
		)
		const tokyo = await invoke(
			getUsageSummaryOp,
			{ db, now: () => now },
			org.principal,
			{ detectedTimezone: ny },
			org.organizationId,
		)
		expect(tokyo.timezone).toBe('Asia/Tokyo')
	})
})

describe('usage Eden client', () => {
	it('keeps daily spend YYYY-MM-DD dates as strings through Eden treaty', async () => {
		const org = await setupUser('eden-daily-date@example.com')
		const cookie = org.headers.get('cookie') ?? ''
		const v1 = treaty<Api>(getApi() as unknown as Api, {
			...EDEN_TREATY_OPTIONS,
			headers: { cookie },
		}).api.v1

		const summary = unwrap(await v1.orgs({ orgId: org.organizationId }).usage.get({ query: {} }))
		expect(summary.organizationId).toBe(org.organizationId)

		const daily = unwrap(
			await v1.orgs({ orgId: org.organizationId }).usage.daily.get({ query: {} }),
		)
		expect(daily.days.length).toBeGreaterThan(0)
		expect(typeof daily.days[0]?.date).toBe('string')
		expect(daily.days[0]?.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)

		const ledger = unwrap(
			await v1
				.orgs({ orgId: org.organizationId })
				.usage.ledger.get({ query: { page: 0, pageSize: 25 } }),
		)
		expect(ledger.page).toBe(0)
	})
})
