// Platform admin server operations. Every mutating and listing function enforces `requirePlatformAdmin`
// and delegates money/billing writes to `@hare/data`'s ledger helpers.
import { DEFAULT_MARKUP_BPS, grant, setCaps, setVoice, suspend } from '@hare/data'
import { organization } from '@hare/data/auth-schema'
import { orgBilling, reconcileRuns } from '@hare/data/schema'
import { usdToMicroUsd } from '@hare/kit/browser'
import { APIError } from 'better-auth/api'
import { desc, eq } from 'drizzle-orm'
import type { Ctx } from './agents.server'
import { requirePlatformAdmin } from './auth-guards'
import {
	GrantCreditsInput,
	SetOrgCapsInput,
	SetOrgSuspendedInput,
	SetOrgVoiceInput,
} from './billing-schema'

/** Returns whether the signed-in caller is a platform admin (never throws 403). */
export async function checkIsPlatformAdmin(ctx: Pick<Ctx, 'auth' | 'headers'>): Promise<boolean> {
	const session = await ctx.auth.api.getSession({ headers: ctx.headers })
	if (!session) return false
	const allowed = await ctx.auth.api.userHasPermission({
		body: { userId: session.user.id, permissions: { user: ['ban'] } },
	})
	return allowed.success
}

/** Lists every organization with its billing status, balance, cap, markup, and voice flag. */
export async function listAdminOrgs(ctx: Ctx) {
	await requirePlatformAdmin(ctx)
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
		voiceEnabled: row.voiceEnabled ?? false,
		status: row.status ?? ('active' as const),
	}))
}

/** Recent reconcile runs across all organizations, newest first. */
export async function listAdminReconcileRuns(ctx: Ctx) {
	await requirePlatformAdmin(ctx)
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
}

function parseUsdInput(value: string, label: string): number {
	try {
		return usdToMicroUsd(value)
	} catch {
		throw new APIError('BAD_REQUEST', {
			message: `${label} must be a valid USD amount (up to 6 decimal places).`,
		})
	}
}

/** Grants credits to an org via `@hare/data`'s `grant` helper. */
export async function adminGrantCredits(ctx: Ctx & { input: GrantCreditsInput }) {
	const session = await requirePlatformAdmin(ctx)
	const input = GrantCreditsInput.parse(ctx.input)
	const microUsd = parseUsdInput(input.amountUsd, 'Grant amount')
	if (microUsd <= 0)
		throw new APIError('BAD_REQUEST', { message: 'Grant amount must be positive.' })

	const ref = input.ref ?? `grant:${crypto.randomUUID()}`
	const posted = await grant(ctx.db, {
		orgId: input.orgId,
		ref,
		microUsd,
		createdBy: session.user.id,
	})
	return { posted, microUsd, ref }
}

/** Sets an org's daily spend cap (null removes it) and markup basis points via `@hare/data`. */
export async function adminSetOrgCaps(ctx: Ctx & { input: SetOrgCapsInput }) {
	await requirePlatformAdmin(ctx)
	const input = SetOrgCapsInput.parse(ctx.input)
	const dailyCapMicroUsd =
		input.dailyCapUsd === null || input.dailyCapUsd === ''
			? null
			: parseUsdInput(input.dailyCapUsd, 'Daily cap')
	if (dailyCapMicroUsd !== null && dailyCapMicroUsd < 0)
		throw new APIError('BAD_REQUEST', { message: 'Daily cap must not be negative.' })

	await setCaps(ctx.db, {
		orgId: input.orgId,
		dailyCapMicroUsd,
		markupBps: input.markupBps,
	})
	return { ok: true as const, dailyCapMicroUsd, markupBps: input.markupBps }
}

/** Suspends or unsuspends an organization via `@hare/data`'s `suspend`. */
export async function adminSetOrgSuspended(ctx: Ctx & { input: SetOrgSuspendedInput }) {
	await requirePlatformAdmin(ctx)
	const input = SetOrgSuspendedInput.parse(ctx.input)
	await suspend(ctx.db, { orgId: input.orgId, suspended: input.suspended })
	return {
		ok: true as const,
		status: input.suspended ? ('suspended' as const) : ('active' as const),
	}
}

/** Toggles voice calls for an organization via `@hare/data`'s `setVoice`. */
export async function adminSetOrgVoice(ctx: Ctx & { input: SetOrgVoiceInput }) {
	await requirePlatformAdmin(ctx)
	const input = SetOrgVoiceInput.parse(ctx.input)
	await setVoice(ctx.db, { orgId: input.orgId, enabled: input.enabled })
	return { ok: true as const, voiceEnabled: input.enabled }
}
