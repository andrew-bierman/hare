// Org usage and platform admin operations over @hare/data (no Better Auth dependency).
import {
	type Db,
	DEFAULT_MARKUP_BPS,
	grant,
	setCaps,
	setOrgTimezone,
	setVoice,
	spendTimeZone,
	suspend,
	isOrganizationClosing,
} from '@hare/data'
import { organization } from '@hare/data/auth-schema'
import { agents, ledgerEntries, orgBilling, reconcileRuns } from '@hare/data/schema'
import { ACCOUNT_CLOSING_MESSAGE, dayKey, dayStart, recentDays } from '@hare/kit/browser'
import { and, count, countDistinct, desc, eq, gte, isNotNull, max, sql, sum } from 'drizzle-orm'
import { defineOperation, OperationError } from './operation'
import {
	AGENT_ADMIN_ROLES,
	DailySpendInput,
	GrantCreditsInput,
	SetOrgCapsInput,
	SetOrgSuspendedInput,
	SetOrgTimezoneInput,
	SetOrgVoiceInput,
	UsageEntriesInput,
	UsageSummaryInput,
} from './schemas'

import {
	AdminOrgsOutput,
	AdminReconcileRunsOutput,
	DailySpendOutput,
	EmptyInput,
	GrantCreditsOutput,
	LedgerEntriesOutput,
	parseUsdInput,
	SetOrgCapsOutput,
	SetOrgSuspendedOutput,
	SetOrgTimezoneOutput,
	SetOrgVoiceOutput,
	UsageSummaryOutput,
} from './usage-admin-schemas'

/**
 * Summary for an org: balance, cap, status, timezone, and today's spend per agent in the org's
 * timezone. When the caller is an owner/admin and the org timezone is still default UTC, adopts the browser's
 * detected timezone.
 */
export const getUsageSummaryOp = defineOperation({
	name: 'getUsageSummary',
	summary: 'Get usage summary and today’s spend per agent for an organization',
	permission: { kind: 'org' },
	mutates: false,
	http: { method: 'GET', path: '/orgs/:orgId/usage' },
	input: UsageSummaryInput,
	output: UsageSummaryOutput,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const canManageTimezone = AGENT_ADMIN_ROLES.includes(org.role)
		const { detectedTimezone } = input

		const [initialBillingRows, orgAgents] = await Promise.all([
			ctx.db.select().from(orgBilling).where(eq(orgBilling.organizationId, org.id)).limit(1),
			ctx.db
				.select({ id: agents.id, name: agents.name })
				.from(agents)
				.where(eq(agents.organizationId, org.id)),
		])
		let billing = initialBillingRows[0]

		if (canManageTimezone && detectedTimezone && detectedTimezone !== 'UTC') {
			if (!billing) {
				const [inserted] = await ctx.db
					.insert(orgBilling)
					.values({ organizationId: org.id, timezone: detectedTimezone })
					.onConflictDoNothing()
					.returning()
				billing =
					inserted ??
					(
						await ctx.db
							.select()
							.from(orgBilling)
							.where(eq(orgBilling.organizationId, org.id))
							.limit(1)
					)[0]
			} else if (billing.timezone === 'UTC') {
				await ctx.db
					.update(orgBilling)
					.set({ timezone: detectedTimezone })
					.where(and(eq(orgBilling.organizationId, org.id), eq(orgBilling.timezone, 'UTC')))
				billing = { ...billing, timezone: detectedTimezone }
			}
		}

		const timeZone = spendTimeZone(billing?.timezone)
		const sinceMs = dayStart(ctx.now ? ctx.now() : Date.now(), timeZone)
		const since = new Date(sinceMs)

		const perAgent = await ctx.db
			.select({
				agentId: ledgerEntries.agentId,
				spent: sum(ledgerEntries.microUsd),
			})
			.from(ledgerEntries)
			.where(
				and(
					eq(ledgerEntries.organizationId, org.id),
					eq(ledgerEntries.kind, 'charge'),
					gte(ledgerEntries.at, since),
				),
			)
			.groupBy(ledgerEntries.agentId)

		const todayOrgSpendMicroUsd = perAgent.reduce(
			(total, row) => total + -Number(row.spent ?? 0),
			0,
		)

		const nameById = new Map(orgAgents.map((a) => [a.id, a.name]))
		const todayByAgent = perAgent
			.map((row) => ({
				agentId: row.agentId ?? 'unknown',
				agentName: (row.agentId && nameById.get(row.agentId)) || row.agentId || 'Unknown agent',
				spendMicroUsd: -Number(row.spent ?? 0),
			}))
			.sort((a, b) => b.spendMicroUsd - a.spendMicroUsd)

		return {
			organizationId: org.id,
			mode: ctx.mode ?? ('hosted' as const),
			balanceMicroUsd: billing?.balanceMicroUsd ?? 0,
			dailyCapMicroUsd: billing?.dailyCapMicroUsd ?? null,
			markupBps: billing?.markupBps ?? DEFAULT_MARKUP_BPS,
			voiceEnabled: billing?.voiceEnabled ?? true,
			status: billing?.status ?? ('active' as const),
			timezone: timeZone,
			canManageTimezone,
			todayStartMs: sinceMs,
			todayOrgSpendMicroUsd,
			todayByAgent,
		}
	},
})

/** Updates the org's spend-day timezone. Owners and admins only. */
export const setOrgTimezoneOp = defineOperation({
	name: 'setOrgTimezone',
	summary: 'Update an organization’s spend-day timezone',
	permission: { kind: 'org', roles: AGENT_ADMIN_ROLES },
	mutates: true,
	http: { method: 'PATCH', path: '/orgs/:orgId/usage/timezone' },
	input: SetOrgTimezoneInput,
	output: SetOrgTimezoneOutput,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		await setOrgTimezone(ctx.db, { orgId: org.id, timezone: input.timezone })
		return { timezone: input.timezone }
	},
})

/** Daily charge spend for the last `days` days (default 30), distinct turns today, and agent activity. */
export const getDailySpendOp = defineOperation({
	name: 'getDailySpend',
	summary: 'Get daily spend, turns today, and agent activity for an organization',
	permission: { kind: 'org' },
	mutates: false,
	http: { method: 'GET', path: '/orgs/:orgId/usage/daily' },
	input: DailySpendInput,
	output: DailySpendOutput,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const now = ctx.now ? ctx.now() : Date.now()
		const daysCount = Math.max(1, Math.min(90, input.days ?? 30))
		const [[billing], activityRows] = await Promise.all([
			ctx.db
				.select({ timezone: orgBilling.timezone })
				.from(orgBilling)
				.where(eq(orgBilling.organizationId, org.id))
				.limit(1),
			ctx.db
				.select({
					agentId: ledgerEntries.agentId,
					lastAt: max(ledgerEntries.at),
				})
				.from(ledgerEntries)
				.where(and(eq(ledgerEntries.organizationId, org.id), isNotNull(ledgerEntries.agentId)))
				.groupBy(ledgerEntries.agentId),
		])
		const timeZone = spendTimeZone(billing?.timezone)

		const todayStart = new Date(dayStart(now, timeZone))

		const { days: dayKeys, start } = recentDays({ now, timeZone, count: daysCount })
		const windowStart = new Date(start)

		// 15-minute buckets keep row counts bounded while preserving exact local day boundaries for all IANA zones.
		const bucketExpr = sql<number>`cast(${ledgerEntries.at} / 900000 as integer)`

		const [bucketRows, [turnsRow]] = await Promise.all([
			ctx.db
				.select({
					bucket: bucketExpr,
					spent: sum(ledgerEntries.microUsd),
				})
				.from(ledgerEntries)
				.where(
					and(
						eq(ledgerEntries.organizationId, org.id),
						eq(ledgerEntries.kind, 'charge'),
						gte(ledgerEntries.at, windowStart),
					),
				)
				.groupBy(bucketExpr),
			ctx.db
				.select({ turns: countDistinct(ledgerEntries.turnId) })
				.from(ledgerEntries)
				.where(
					and(
						eq(ledgerEntries.organizationId, org.id),
						eq(ledgerEntries.kind, 'charge'),
						gte(ledgerEntries.at, todayStart),
					),
				),
		])

		const spendByDay = new Map<string, number>()
		for (const row of bucketRows) {
			const key = dayKey(Number(row.bucket) * 900_000, timeZone)
			spendByDay.set(key, (spendByDay.get(key) ?? 0) + -Number(row.spent ?? 0))
		}

		const lastActivityByAgent: Record<string, number> = {}
		for (const row of activityRows) {
			if (!row.agentId || !row.lastAt) continue
			const ms = row.lastAt instanceof Date ? row.lastAt.getTime() : Number(row.lastAt)
			if (Number.isFinite(ms)) lastActivityByAgent[row.agentId] = ms
		}

		return {
			timeZone,
			days: dayKeys.map((date) => ({
				date,
				spendMicroUsd: spendByDay.get(date) ?? 0,
			})),
			turnsToday: Number(turnsRow?.turns ?? 0),
			lastActivityByAgent,
		}
	},
})

/** Paginated ledger entries for the org, newest first. */
export const listLedgerEntriesOp = defineOperation({
	name: 'listLedgerEntries',
	summary: 'List paginated ledger entries for an organization',
	permission: { kind: 'org' },
	mutates: false,
	http: { method: 'GET', path: '/orgs/:orgId/usage/ledger' },
	input: UsageEntriesInput,
	output: LedgerEntriesOutput,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const { page, pageSize } = input

		const [[totalRow], orgAgents, rows] = await Promise.all([
			ctx.db
				.select({ total: count() })
				.from(ledgerEntries)
				.where(eq(ledgerEntries.organizationId, org.id)),
			ctx.db
				.select({ id: agents.id, name: agents.name })
				.from(agents)
				.where(eq(agents.organizationId, org.id)),
			ctx.db
				.select({
					id: ledgerEntries.id,
					kind: ledgerEntries.kind,
					microUsd: ledgerEntries.microUsd,
					baseMicroUsd: ledgerEntries.baseMicroUsd,
					ref: ledgerEntries.ref,
					agentId: ledgerEntries.agentId,
					turnId: ledgerEntries.turnId,
					step: ledgerEntries.step,
					meter: ledgerEntries.meter,
					model: ledgerEntries.model,
					fallback: ledgerEntries.fallback,
					credential: ledgerEntries.credential,
					costSource: ledgerEntries.costSource,
					adjusts: ledgerEntries.adjusts,
					at: ledgerEntries.at,
				})
				.from(ledgerEntries)
				.where(eq(ledgerEntries.organizationId, org.id))
				.orderBy(desc(ledgerEntries.at), desc(ledgerEntries.id))
				.limit(pageSize)
				.offset(page * pageSize),
		])

		const nameById = new Map(orgAgents.map((a) => [a.id, a.name]))

		return {
			items: rows.map((row) => ({
				...row,
				at: row.at.getTime(),
				agentName: row.agentId ? (nameById.get(row.agentId) ?? row.agentId) : null,
			})),
			total: Number(totalRow?.total ?? 0),
			page,
			pageSize,
		}
	},
})

/** Lists every organization with its billing status, balance, cap, markup, and voice flag. */
export const listAdminOrgsOp = defineOperation({
	name: 'listAdminOrgs',
	summary: 'List all organizations and their billing settings (platform admin)',
	permission: { kind: 'platformAdmin' },
	mutates: false,
	http: { method: 'GET', path: '/admin/orgs' },
	input: EmptyInput,
	output: AdminOrgsOutput,
	run: async (ctx) => {
		const rows = await ctx.db
			.select({
				id: organization.id,
				name: organization.name,
				slug: organization.slug,
				createdAt: organization.createdAt,
				balanceMicroUsd: orgBilling.balanceMicroUsd,
				dailyCapMicroUsd: orgBilling.dailyCapMicroUsd,
				markupBps: orgBilling.markupBps,
				voiceEnabled: orgBilling.voiceEnabled,
				status: orgBilling.status,
			})
			.from(organization)
			.leftJoin(orgBilling, eq(orgBilling.organizationId, organization.id))
			.orderBy(desc(organization.createdAt))

		return rows.map((row) => ({
			id: row.id,
			name: row.name,
			slug: row.slug,
			createdAt: row.createdAt.getTime(),
			balanceMicroUsd: row.balanceMicroUsd ?? 0,
			dailyCapMicroUsd: row.dailyCapMicroUsd ?? null,
			markupBps: row.markupBps ?? DEFAULT_MARKUP_BPS,
			voiceEnabled: row.voiceEnabled ?? true,
			status: row.status ?? ('active' as const),
		}))
	},
})

/** Recent reconcile runs across all organizations, newest first. */
export const listAdminReconcileRunsOp = defineOperation({
	name: 'listAdminReconcileRuns',
	summary: 'List recent reconcile runs across all organizations (platform admin)',
	permission: { kind: 'platformAdmin' },
	mutates: false,
	http: { method: 'GET', path: '/admin/reconcile-runs' },
	input: EmptyInput,
	output: AdminReconcileRunsOutput,
	run: async (ctx) => {
		const rows = await ctx.db
			.select({
				id: reconcileRuns.id,
				windowStart: reconcileRuns.windowStart,
				windowEnd: reconcileRuns.windowEnd,
				organizationId: reconcileRuns.organizationId,
				organizationName: organization.name,
				ledgerBaseMicroUsd: reconcileRuns.ledgerBaseMicroUsd,
				gatewayMicroUsd: reconcileRuns.gatewayMicroUsd,
				gatewayChecked: reconcileRuns.gatewayChecked,
				balanceDriftMicroUsd: reconcileRuns.balanceDriftMicroUsd,
				status: reconcileRuns.status,
				at: reconcileRuns.at,
			})
			.from(reconcileRuns)
			.leftJoin(organization, eq(organization.id, reconcileRuns.organizationId))
			.orderBy(desc(reconcileRuns.at))
			.limit(50)

		return rows.map((row) => ({
			...row,
			organizationName: row.organizationName ?? row.organizationId,
			windowStart: row.windowStart.getTime(),
			windowEnd: row.windowEnd.getTime(),
			at: row.at.getTime(),
		}))
	},
})

/** Admin operations take any org id, so a mistyped one is refused here instead of failing a foreign key. */
async function requireOrganization(db: Db, orgId: string) {
	const [row] = await db
		.select({ id: organization.id })
		.from(organization)
		.where(eq(organization.id, orgId))
		.limit(1)
	if (!row) throw new OperationError('NOT_FOUND', 'No such organization.')
}

/** Grants credits to an org via `@hare/data`'s `grant` helper. */
export const grantCreditsOp = defineOperation({
	name: 'grantCredits',
	summary: 'Grant prepaid credits to an organization (platform admin)',
	permission: { kind: 'platformAdmin' },
	mutates: true,
	http: { method: 'POST', path: '/admin/orgs/:orgId/grant' },
	input: GrantCreditsInput,
	output: GrantCreditsOutput,
	run: async (ctx, input) => {
		const microUsd = parseUsdInput(input.amountUsd, 'Grant amount')
		if (microUsd <= 0) {
			throw new OperationError('BAD_REQUEST', 'Grant amount must be positive.')
		}
		await requireOrganization(ctx.db, input.orgId)
		// Credit added to it would go with the account.
		if (await isOrganizationClosing(ctx.db, input.orgId))
			throw new OperationError('CONFLICT', ACCOUNT_CLOSING_MESSAGE)
		const ref = input.ref ?? `grant:${crypto.randomUUID()}`
		const posted = await grant(ctx.db, {
			orgId: input.orgId,
			ref,
			microUsd,
			createdBy: ctx.principal.user.id,
		})
		return { posted, microUsd, ref }
	},
})

/** Sets an org's daily spend cap (null removes it) and markup basis points via `@hare/data`. */
export const setOrgCapsOp = defineOperation({
	name: 'setOrgCaps',
	summary: 'Set an organization’s daily spend cap and markup basis points (platform admin)',
	permission: { kind: 'platformAdmin' },
	mutates: true,
	http: { method: 'PATCH', path: '/admin/orgs/:orgId/caps' },
	input: SetOrgCapsInput,
	output: SetOrgCapsOutput,
	run: async (ctx, input) => {
		const dailyCapMicroUsd =
			input.dailyCapUsd === null || input.dailyCapUsd === ''
				? null
				: parseUsdInput(input.dailyCapUsd, 'Daily cap')
		if (dailyCapMicroUsd !== null && dailyCapMicroUsd < 0) {
			throw new OperationError('BAD_REQUEST', 'Daily cap must not be negative.')
		}
		await requireOrganization(ctx.db, input.orgId)
		await setCaps(ctx.db, {
			orgId: input.orgId,
			dailyCapMicroUsd,
			markupBps: input.markupBps,
		})
		return { ok: true as const, dailyCapMicroUsd, markupBps: input.markupBps }
	},
})

/** Suspends or unsuspends an organization via `@hare/data`'s `suspend`. */
export const setOrgSuspendedOp = defineOperation({
	name: 'setOrgSuspended',
	summary: 'Suspend or unsuspend an organization (platform admin)',
	permission: { kind: 'platformAdmin' },
	mutates: true,
	http: { method: 'PATCH', path: '/admin/orgs/:orgId/status' },
	input: SetOrgSuspendedInput,
	output: SetOrgSuspendedOutput,
	run: async (ctx, input) => {
		await requireOrganization(ctx.db, input.orgId)
		await suspend(ctx.db, { orgId: input.orgId, suspended: input.suspended })
		return {
			ok: true as const,
			status: input.suspended ? ('suspended' as const) : ('active' as const),
		}
	},
})

/** Toggles voice calls for an organization via `@hare/data`'s `setVoice`. */
export const setOrgVoiceOp = defineOperation({
	name: 'setOrgVoice',
	summary: 'Toggle voice calls for an organization (platform admin)',
	permission: { kind: 'platformAdmin' },
	mutates: true,
	http: { method: 'PATCH', path: '/admin/orgs/:orgId/voice' },
	input: SetOrgVoiceInput,
	output: SetOrgVoiceOutput,
	run: async (ctx, input) => {
		await requireOrganization(ctx.db, input.orgId)
		await setVoice(ctx.db, { orgId: input.orgId, enabled: input.enabled })
		return { ok: true as const, voiceEnabled: input.enabled }
	},
})
