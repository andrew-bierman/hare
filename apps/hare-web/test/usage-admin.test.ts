import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { charge, createDb } from '@hare/data'
import { agents, ledgerEntries, orgBilling, reconcileRuns } from '@hare/data/schema'
import { formatMicroUsd, microUsdToUsd, usdToMicroUsd } from '@hare/kit/browser'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import {
	adminGrantCredits,
	adminSetOrgCaps,
	adminSetOrgSuspended,
	adminSetOrgVoice,
	checkIsPlatformAdmin,
	listAdminOrgs,
	listAdminReconcileRuns,
} from '../src/lib/admin.server'
import { requireMember } from '../src/lib/auth-guards'
import { issueConnectToken } from '../src/lib/connect-token'
import {
	getOrgUsageSummary,
	listOrgLedgerEntries,
	updateOrgTimezone,
} from '../src/lib/usage.server'
import { auth, signUp } from './helpers'

const db = createDb(env.DB)

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

async function setupUser(email: string, extra: Record<string, unknown> = {}) {
	const user = await signUp(email, extra)
	const { organizationId } = await requireMember({ auth, headers: user.headers })
	return { ...user, organizationId }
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

describe('admin authorization', () => {
	it('returns FORBIDDEN on every admin server function for non-admins', async () => {
		const plain = await setupUser('non-admin@example.com')
		const ctx = { auth, headers: plain.headers, db }

		expect(await checkIsPlatformAdmin(ctx)).toBe(false)
		await expect(listAdminOrgs(ctx)).rejects.toMatchObject({ statusCode: 403 })
		await expect(listAdminReconcileRuns(ctx)).rejects.toMatchObject({ statusCode: 403 })
		await expect(
			adminGrantCredits({ ...ctx, input: { orgId: plain.organizationId, amountUsd: '5' } }),
		).rejects.toMatchObject({ statusCode: 403 })
		await expect(
			adminSetOrgCaps({
				...ctx,
				input: { orgId: plain.organizationId, dailyCapUsd: '10', markupBps: 12_500 },
			}),
		).rejects.toMatchObject({ statusCode: 403 })
		await expect(
			adminSetOrgSuspended({ ...ctx, input: { orgId: plain.organizationId, suspended: true } }),
		).rejects.toMatchObject({ statusCode: 403 })
		await expect(
			adminSetOrgVoice({ ...ctx, input: { orgId: plain.organizationId, enabled: true } }),
		).rejects.toMatchObject({ statusCode: 403 })
	})

	it('returns UNAUTHORIZED for signed-out callers', async () => {
		const ctx = { auth, headers: new Headers(), db }
		expect(await checkIsPlatformAdmin(ctx)).toBe(false)
		await expect(listAdminOrgs(ctx)).rejects.toMatchObject({ statusCode: 401 })
		await expect(getOrgUsageSummary(ctx)).rejects.toMatchObject({ statusCode: 401 })
		await expect(listOrgLedgerEntries(ctx)).rejects.toMatchObject({ statusCode: 401 })
	})
})

describe('admin operations', () => {
	it('grants credits once per ref, writes a ledger entry, and moves the balance', async () => {
		const admin = await setupUser('admin-grant@example.com', { role: 'admin' })
		const target = await setupUser('target-grant@example.com')
		const ctx = { auth, headers: admin.headers, db }

		expect(await checkIsPlatformAdmin(ctx)).toBe(true)
		const ref = `grant:${crypto.randomUUID()}`

		const first = await adminGrantCredits({
			...ctx,
			input: { orgId: target.organizationId, amountUsd: '12.50', ref },
		})
		expect(first).toEqual({ posted: true, microUsd: 12_500_000, ref })

		// Replaying the same ref is idempotent.
		const second = await adminGrantCredits({
			...ctx,
			input: { orgId: target.organizationId, amountUsd: '12.50', ref },
		})
		expect(second.posted).toBe(false)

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
		const ctx = { auth, headers: admin.headers, db }

		await adminSetOrgCaps({
			...ctx,
			input: { orgId: target.organizationId, dailyCapUsd: '25.00', markupBps: 15_000 },
		})
		await adminSetOrgVoice({
			...ctx,
			input: { orgId: target.organizationId, enabled: true },
		})

		const orgs = await listAdminOrgs(ctx)
		const row = orgs.find((o) => o.id === target.organizationId)
		expect(row).toMatchObject({
			dailyCapMicroUsd: 25_000_000,
			markupBps: 15_000,
			voiceEnabled: true,
			status: 'active',
		})

		// Clearing the daily cap sets it to null.
		await adminSetOrgCaps({
			...ctx,
			input: { orgId: target.organizationId, dailyCapUsd: null, markupBps: 12_500 },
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
		const runs = await listAdminReconcileRuns(ctx)
		expect(
			runs.some((r) => r.organizationId === target.organizationId && r.status === 'drift'),
		).toBe(true)
	})

	it('suspends an org and blocks connectToken until unsuspended', async () => {
		const admin = await setupUser('admin-suspend@example.com', { role: 'admin' })
		const target = await setupUser('target-suspend@example.com')
		const ctx = { auth, headers: admin.headers, db }

		const agentId = `agent_${crypto.randomUUID()}`
		await db.insert(agents).values({
			id: agentId,
			organizationId: target.organizationId,
			name: 'Helper',
			templateId: 'assistant',
		})
		await adminGrantCredits({
			...ctx,
			input: { orgId: target.organizationId, amountUsd: '5' },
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
		await adminSetOrgSuspended({
			...ctx,
			input: { orgId: target.organizationId, suspended: true },
		})
		await expect(
			issueConnectToken({ auth, headers: target.headers, db, agentId }),
		).rejects.toMatchObject({ statusCode: 403 })

		// Unsuspended org works again.
		await adminSetOrgSuspended({
			...ctx,
			input: { orgId: target.organizationId, suspended: false },
		})
		const tokenAfter = await issueConnectToken({
			auth,
			headers: target.headers,
			db,
			agentId,
		})
		expect(tokenAfter.token).toBeTruthy()
	})
})

describe('usage scoping and pagination', () => {
	it('scopes summary and ledger entries strictly to the active org', async () => {
		const admin = await setupUser('admin-scope@example.com', { role: 'admin' })
		const orgA = await setupUser('org-a@example.com')
		const orgB = await setupUser('org-b@example.com')
		const adminCtx = { auth, headers: admin.headers, db }

		const agentA = `agent_${crypto.randomUUID()}`
		const agentB = `agent_${crypto.randomUUID()}`
		await db.insert(agents).values([
			{ id: agentA, organizationId: orgA.organizationId, name: 'Alpha', templateId: 'assistant' },
			{ id: agentB, organizationId: orgB.organizationId, name: 'Beta', templateId: 'assistant' },
		])

		await adminGrantCredits({
			...adminCtx,
			input: { orgId: orgA.organizationId, amountUsd: '10' },
		})
		await adminGrantCredits({
			...adminCtx,
			input: { orgId: orgB.organizationId, amountUsd: '20' },
		})

		const now = Date.now()
		await charge(db, {
			orgId: orgA.organizationId,
			ref: `${orgA.organizationId}:t1:0:tokens`,
			chargeMicroUsd: 1_250,
			baseMicroUsd: 1_000,
			meter: 'tokens',
			agentId: agentA,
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
			model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
			at: new Date(now),
		})

		const summaryA = await getOrgUsageSummary({ auth, headers: orgA.headers, db, now })
		expect(summaryA.organizationId).toBe(orgA.organizationId)
		expect(summaryA.balanceMicroUsd).toBe(10_000_000 - 1_250)
		expect(summaryA.todayOrgSpendMicroUsd).toBe(1_250)
		expect(summaryA.todayByAgent).toEqual([
			{ agentId: agentA, agentName: 'Alpha', spendMicroUsd: 1_250 },
		])

		const pageA = await listOrgLedgerEntries({
			auth,
			headers: orgA.headers,
			db,
			input: { page: 0, pageSize: 10 },
		})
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
		const detected = await getOrgUsageSummary({
			auth,
			headers: org.headers,
			db,
			now,
			input: { detectedTimezone: ny },
		})
		expect(detected.timezone).toBe(ny)
		expect(detected.canManageTimezone).toBe(true)
		expect(detected.todayStartMs).toBe(Date.parse('2026-03-08T05:00:00Z'))
		expect(detected.todayOrgSpendMicroUsd).toBe(600)

		// Explicit change to UTC sticks and is not overwritten by a subsequent load? Note: UTC is default,
		// so test changing to Tokyo and confirming detectedTimezone does not overwrite a non-UTC zone.
		await updateOrgTimezone({
			auth,
			headers: org.headers,
			db,
			input: { timezone: 'Asia/Tokyo' },
		})
		const tokyo = await getOrgUsageSummary({
			auth,
			headers: org.headers,
			db,
			now,
			input: { detectedTimezone: ny },
		})
		expect(tokyo.timezone).toBe('Asia/Tokyo')
	})
})
