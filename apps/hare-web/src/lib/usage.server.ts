// Org usage queries scoped to the caller's active organization.
import { agents, DEFAULT_MARKUP_BPS, ledgerEntries, orgBilling } from '@hare/data/schema'
import { dayStart } from '@hare/kit/browser'
import { and, count, desc, eq, gte, sum } from 'drizzle-orm'
import type { Ctx } from './agents.server'
import { requireMember } from './auth-guards'
import { UsageEntriesInput } from './billing-schema'

/** Summary for the active org: balance, cap, status, and today's UTC spend per agent. */
export async function getOrgUsageSummary(ctx: Ctx & { now?: number }) {
	const { organizationId } = await requireMember(ctx)
	const sinceMs = dayStart(ctx.now ?? Date.now(), 'UTC')
	const since = new Date(sinceMs)

	const [[billing], orgAgents, [todayTotal], perAgent] = await Promise.all([
		ctx.db.select().from(orgBilling).where(eq(orgBilling.organizationId, organizationId)).limit(1),
		ctx.db
			.select({ id: agents.id, name: agents.name })
			.from(agents)
			.where(eq(agents.organizationId, organizationId)),
		ctx.db
			.select({ spent: sum(ledgerEntries.microUsd) })
			.from(ledgerEntries)
			.where(
				and(
					eq(ledgerEntries.organizationId, organizationId),
					eq(ledgerEntries.kind, 'charge'),
					gte(ledgerEntries.at, since),
				),
			),
		ctx.db
			.select({
				agentId: ledgerEntries.agentId,
				spent: sum(ledgerEntries.microUsd),
			})
			.from(ledgerEntries)
			.where(
				and(
					eq(ledgerEntries.organizationId, organizationId),
					eq(ledgerEntries.kind, 'charge'),
					gte(ledgerEntries.at, since),
				),
			)
			.groupBy(ledgerEntries.agentId),
	])

	const nameById = new Map(orgAgents.map((a) => [a.id, a.name]))
	const todayByAgent = perAgent
		.map((row) => ({
			agentId: row.agentId ?? 'unknown',
			agentName: (row.agentId && nameById.get(row.agentId)) || row.agentId || 'Unknown agent',
			spendMicroUsd: -Number(row.spent ?? 0),
		}))
		.sort((a, b) => b.spendMicroUsd - a.spendMicroUsd)

	return {
		organizationId,
		balanceMicroUsd: billing?.balanceMicroUsd ?? 0,
		dailyCapMicroUsd: billing?.dailyCapMicroUsd ?? null,
		markupBps: billing?.markupBps ?? DEFAULT_MARKUP_BPS,
		voiceEnabled: billing?.voiceEnabled ?? false,
		status: billing?.status ?? ('active' as const),
		todayStartMs: sinceMs,
		todayOrgSpendMicroUsd: -Number(todayTotal?.spent ?? 0),
		todayByAgent,
	}
}

/** Paginated ledger entries for the active org, newest first. */
export async function listOrgLedgerEntries(ctx: Ctx & { input?: UsageEntriesInput }) {
	const { organizationId } = await requireMember(ctx)
	const { page, pageSize } = UsageEntriesInput.parse(ctx.input ?? {})

	const [[totalRow], orgAgents, rows] = await Promise.all([
		ctx.db
			.select({ total: count() })
			.from(ledgerEntries)
			.where(eq(ledgerEntries.organizationId, organizationId)),
		ctx.db
			.select({ id: agents.id, name: agents.name })
			.from(agents)
			.where(eq(agents.organizationId, organizationId)),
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
			.where(eq(ledgerEntries.organizationId, organizationId))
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
}
