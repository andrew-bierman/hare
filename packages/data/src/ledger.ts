// The org ledger (plan §6): an append-only journal of integer micro-USD entries with a cached balance that is
// only ever written in the same D1 batch (one transaction) as the entry that changes it. `ref` is the
// idempotency key, so a replayed charge or grant inserts nothing and leaves the balance alone.
import {
	assertMicro,
	type CapMode,
	dayStart,
	type HareMode,
	isTimeZone,
	type TurnOrigin,
} from '@hare/kit'
import { and, eq, exists, gte, inArray, lt, or, sql, sum } from 'drizzle-orm'
import type { Db } from './index'
import { REFUSALS, type Refusal, type RefusalCode } from './refusals'
import {
	agents,
	DEFAULT_MARKUP_BPS,
	ledgerEntries,
	type meters,
	modelCatalog,
	orgBilling,
	reconcileRuns,
} from './schema'

export type Meter = (typeof meters)[number]

interface Posting {
	orgId: string
	ref: string
	kind: 'grant' | 'charge' | 'adjust'
	/** Signed: positive adds to the balance. */
	microUsd: number
	baseMicroUsd?: number | null
	agentId?: string | null
	parentAgentId?: string | null
	userId?: string | null
	turnId?: string | null
	step?: number | null
	meter?: Meter | null
	credential?: 'credits' | 'byok'
	model?: string | null
	fallback?: boolean
	gatewayLogId?: string | null
	qty?: Record<string, number> | null
	adjusts?: string | null
	createdBy?: string | null
	at?: Date
}

/** Writes an entry and moves the balance in one batch; false when the `ref` was already posted. */
async function post(db: Db, p: Posting): Promise<boolean> {
	assertMicro(p.microUsd)
	if (p.baseMicroUsd !== null && p.baseMicroUsd !== undefined)
		assertMicro(p.baseMicroUsd, 'base cost')
	const id = crypto.randomUUID()
	const [, inserted] = await db.batch([
		db.insert(orgBilling).values({ organizationId: p.orgId }).onConflictDoNothing(),
		db
			.insert(ledgerEntries)
			.values({
				id,
				organizationId: p.orgId,
				kind: p.kind,
				microUsd: p.microUsd,
				baseMicroUsd: p.baseMicroUsd ?? null,
				ref: p.ref,
				agentId: p.agentId ?? null,
				parentAgentId: p.parentAgentId ?? null,
				userId: p.userId ?? null,
				turnId: p.turnId ?? null,
				step: p.step ?? null,
				meter: p.meter ?? null,
				model: p.model ?? null,
				fallback: p.fallback ?? false,
				gatewayLogId: p.gatewayLogId ?? null,
				credential: p.credential ?? (p.kind === 'charge' ? 'credits' : null),
				costSource: p.kind === 'charge' ? 'catalog' : null,
				qty: p.qty ?? null,
				adjusts: p.adjusts ?? null,
				createdBy: p.createdBy ?? null,
				...(p.at && { at: p.at }),
			})
			.onConflictDoNothing({ target: ledgerEntries.ref }),
		// Moves only when this batch's entry exists: a replayed ref inserted nothing, so the new id is absent.
		db
			.update(orgBilling)
			.set({ balanceMicroUsd: sql`${orgBilling.balanceMicroUsd} + ${p.microUsd}` })
			.where(
				and(
					eq(orgBilling.organizationId, p.orgId),
					exists(
						db
							.select({ one: sql`1` })
							.from(ledgerEntries)
							.where(eq(ledgerEntries.id, id)),
					),
				),
			),
	])
	return (inserted as unknown as D1Result).meta.changes === 1
}

/** A metered charge: `chargeMicroUsd` is what the org pays (after markup), `baseMicroUsd` the cost before it. */
export async function charge(
	db: Db,
	input: {
		orgId: string
		ref: string
		chargeMicroUsd: number
		baseMicroUsd: number
		meter: Meter
		credential?: 'credits' | 'byok'
		agentId?: string
		parentAgentId?: string
		userId?: string
		turnId?: string
		step?: number
		model?: string
		fallback?: boolean
		gatewayLogId?: string
		qty?: Record<string, number>
		at?: Date
	},
): Promise<boolean> {
	const { chargeMicroUsd, ...rest } = input
	if (assertMicro(chargeMicroUsd) < 0) throw new RangeError('A charge must not be negative')
	// Usage on the org's own provider key or gateway is recorded, never billed: its provider bills it.
	if (input.credential === 'byok' && (chargeMicroUsd !== 0 || input.baseMicroUsd !== 0)) {
		throw new RangeError('Usage on an org’s own provider key is never billed')
	}
	return post(db, { ...rest, kind: 'charge', microUsd: -chargeMicroUsd })
}

/** Adds credits. `ref` is `grant:{uuid}` minted by the admin form, so a double submit grants once. */
export async function grant(
	db: Db,
	input: { orgId: string; ref: string; microUsd: number; createdBy?: string; at?: Date },
): Promise<boolean> {
	if (assertMicro(input.microUsd) <= 0) throw new RangeError('A grant must be positive')
	return post(db, { ...input, kind: 'grant' })
}

/** Corrects an earlier entry with a signed amount; the entry it corrects is named, never edited. */
export async function adjust(
	db: Db,
	input: {
		orgId: string
		ref: string
		microUsd: number
		adjusts: string
		createdBy?: string
		at?: Date
	},
): Promise<boolean> {
	return post(db, { ...input, kind: 'adjust' })
}

/** Sets the org's daily cap (null removes it) and markup. */
export async function setCaps(
	db: Db,
	input: { orgId: string; dailyCapMicroUsd?: number | null; markupBps?: number },
) {
	const { orgId, dailyCapMicroUsd, markupBps } = input
	if (
		dailyCapMicroUsd !== null &&
		dailyCapMicroUsd !== undefined &&
		assertMicro(dailyCapMicroUsd, 'daily cap') < 0
	)
		throw new RangeError('A daily cap must not be negative')
	if (markupBps !== undefined && assertMicro(markupBps, 'markup') < 0)
		throw new RangeError('Markup must not be negative')
	await db
		.insert(orgBilling)
		.values({
			organizationId: orgId,
			dailyCapMicroUsd,
			...(markupBps !== undefined && { markupBps }),
		})
		.onConflictDoUpdate({
			target: orgBilling.organizationId,
			set: {
				...(dailyCapMicroUsd !== undefined && { dailyCapMicroUsd }),
				...(markupBps !== undefined && { markupBps }),
			},
		})
}

/** Suspends or restores an org or one agent; a suspended one runs no turns. */
export async function suspend(
	db: Db,
	input: ({ orgId: string } | { agentId: string }) & { suspended: boolean },
) {
	const status = input.suspended ? 'suspended' : 'active'
	if ('orgId' in input) {
		await db
			.insert(orgBilling)
			.values({ organizationId: input.orgId, status })
			.onConflictDoUpdate({ target: orgBilling.organizationId, set: { status } })
	} else {
		await db.update(agents).set({ status }).where(eq(agents.id, input.agentId))
	}
}

/** Allows or blocks voice calls for an org. */
export async function setVoice(db: Db, input: { orgId: string; enabled: boolean }) {
	await db
		.insert(orgBilling)
		.values({ organizationId: input.orgId, voiceEnabled: input.enabled })
		.onConflictDoUpdate({
			target: orgBilling.organizationId,
			set: { voiceEnabled: input.enabled },
		})
}

/**
 * How a chosen UTC is stored. The column's default, `UTC`, means nobody has chosen yet, and the browser's
 * timezone replaces it; this names the same zone and is kept.
 */
const CHOSEN_UTC = 'Etc/UTC'

/** The org's spend-day timezone to compute with and show, from what is stored. */
export function spendTimeZone(stored: string | undefined): string {
	return stored && stored !== CHOSEN_UTC && isTimeZone(stored) ? stored : 'UTC'
}

/** Sets the org's spend-day timezone (validated as an IANA name). */
export async function setOrgTimezone(db: Db, input: { orgId: string; timezone: string }) {
	if (!isTimeZone(input.timezone)) throw new RangeError('Not an IANA time zone')
	const timezone = input.timezone === 'UTC' ? CHOSEN_UTC : input.timezone
	await db.insert(orgBilling).values({ organizationId: input.orgId, timezone }).onConflictDoUpdate({
		target: orgBilling.organizationId,
		set: { timezone },
	})
}

export type { Refusal, RefusalCode } from './refusals'

/**
 * What the org has been charged since `since` (positive micro-USD), optionally for one agent: its own charges
 * plus those of the sub-agent runs it started, so a parent's cap covers its sub-agents' spend.
 */
async function spentSince(db: Db, input: { orgId: string; agentId?: string; since: number }) {
	const [row] = await db
		.select({ spent: sum(ledgerEntries.microUsd) })
		.from(ledgerEntries)
		.where(
			and(
				eq(ledgerEntries.organizationId, input.orgId),
				eq(ledgerEntries.kind, 'charge'),
				gte(ledgerEntries.at, new Date(input.since)),
				input.agentId
					? or(
							eq(ledgerEntries.agentId, input.agentId),
							eq(ledgerEntries.parentAgentId, input.agentId),
						)
					: undefined,
			),
		)
	return -Number(row?.spent ?? 0)
}

/**
 * Outcome of evaluating the ledger spend gate. `downgraded` is true in `soft_events` mode when an event turn
 * has reached the agent's daily cap (so it runs on the cheaper fallback model) but is still below the hard
 * ceiling.
 */
export type SpendGateDecision =
	{ action: 'allow'; downgraded: boolean } | { action: 'refuse'; refusal: Refusal }

/**
 * Evaluates the turn and step gate. Refuses when the org or agent is suspended, the balance is not positive,
 * or today's org spend has reached the org cap. An `unbilled` turn (its model runs on the org's own
 * provider key or gateway) is refused only by suspension: it costs the org nothing here.
 *
 * For the agent's own cap:
 * - In `hard` mode (default), stops every turn once today's agent spend reaches `agentCapMicroUsd`.
 * - In `soft_events` mode, `user` turns are never blocked by the agent's daily cap; `event` turns downgrade
 *   to the fallback model once `agentCapMicroUsd` is reached and stop only at `eventCeilingMicroUsd`.
 *
 * Caps are read from the ledger itself, so a cap and the balance never disagree; "today" starts at midnight
 * in the org's timezone for both caps.
 */
export async function evaluateSpendGate(
	db: Db,
	input: {
		orgId: string
		agentId: string
		/** The agent's daily cap; null for none. */
		agentCapMicroUsd: number | null
		/** How the agent's daily cap applies (`hard` by default). */
		capMode?: CapMode
		/** Hard ceiling for event turns in `soft_events` mode; null for no separate ceiling. */
		eventCeilingMicroUsd?: number | null
		/** Who started the turn (`user` by default). */
		origin?: TurnOrigin
		now?: number
		/** A cost already incurred but not yet posted (the step that just ran), counted as spent. */
		pendingMicroUsd?: number
		/** In `"self"` mode, skips the `no_balance` check while keeping suspension and daily caps. */
		mode?: HareMode
		/**
		 * The turn's model runs on the org's own provider key or gateway, so hare bills nothing for it:
		 * neither the balance nor a spend cap can refuse it. Suspension still does.
		 */
		unbilled?: boolean
	},
): Promise<SpendGateDecision> {
	const {
		orgId,
		agentId,
		agentCapMicroUsd,
		capMode = 'hard',
		eventCeilingMicroUsd = null,
		origin = 'user',
		now = Date.now(),
		mode,
	} = input
	const pending = assertMicro(input.pendingMicroUsd ?? 0, 'pending cost')
	const [[org], [agent]] = await db.batch([
		db
			.select({
				status: orgBilling.status,
				balanceMicroUsd: orgBilling.balanceMicroUsd,
				dailyCapMicroUsd: orgBilling.dailyCapMicroUsd,
				timezone: orgBilling.timezone,
			})
			.from(orgBilling)
			.where(eq(orgBilling.organizationId, orgId))
			.limit(1),
		db.select({ status: agents.status }).from(agents).where(eq(agents.id, agentId)).limit(1),
	])
	const refuse = (code: RefusalCode): SpendGateDecision => ({
		action: 'refuse',
		refusal: { code, message: REFUSALS[code] },
	})
	if (org?.status === 'suspended') return refuse('org_suspended')
	if (agent?.status === 'suspended') return refuse('agent_suspended')
	if (input.unbilled) return { action: 'allow', downgraded: false }
	if (mode !== 'self' && (!org || org.balanceMicroUsd - pending <= 0)) return refuse('no_balance')
	const needOrgSpent = Boolean(org && org.dailyCapMicroUsd !== null)
	const needAgentSpent =
		capMode === 'soft_events'
			? origin !== 'user' && (eventCeilingMicroUsd !== null || agentCapMicroUsd !== null)
			: agentCapMicroUsd !== null
	if (!needOrgSpent && !needAgentSpent) return { action: 'allow', downgraded: false }
	const timeZone = org && isTimeZone(org.timezone) ? org.timezone : 'UTC'
	const since = dayStart(now, timeZone)
	let orgSpent = 0
	let agentSpent = 0
	if (needOrgSpent && needAgentSpent) {
		const [row] = await db
			.select({
				orgSpent: sum(ledgerEntries.microUsd),
				agentSpent: sql<
					string | number | null
				>`sum(case when ${ledgerEntries.agentId} = ${agentId} or ${ledgerEntries.parentAgentId} = ${agentId} then ${ledgerEntries.microUsd} else 0 end)`,
			})
			.from(ledgerEntries)
			.where(
				and(
					eq(ledgerEntries.organizationId, orgId),
					eq(ledgerEntries.kind, 'charge'),
					gte(ledgerEntries.at, new Date(since)),
				),
			)
		orgSpent = -Number(row?.orgSpent ?? 0)
		agentSpent = -Number(row?.agentSpent ?? 0)
	} else if (needOrgSpent) {
		orgSpent = await spentSince(db, { orgId, since })
	} else {
		agentSpent = await spentSince(db, { orgId, agentId, since })
	}
	if (org && org.dailyCapMicroUsd !== null && orgSpent + pending >= org.dailyCapMicroUsd)
		return refuse('org_cap')
	const totalAgent = agentSpent + pending
	if (capMode === 'soft_events') {
		if (origin === 'user') return { action: 'allow', downgraded: false }
		if (eventCeilingMicroUsd !== null && totalAgent >= eventCeilingMicroUsd)
			return refuse('agent_cap')
		return {
			action: 'allow',
			downgraded: agentCapMicroUsd !== null && totalAgent >= agentCapMicroUsd,
		}
	}
	if (agentCapMicroUsd !== null && totalAgent >= agentCapMicroUsd) return refuse('agent_cap')
	return { action: 'allow', downgraded: false }
}

/**
 * The turn and step gate returning a `Refusal` when blocked, or `null` when allowed. See `evaluateSpendGate`
 * when the caller also needs the `downgraded` flag for `soft_events` mode.
 */
export async function spendGate(
	db: Db,
	input: Parameters<typeof evaluateSpendGate>[1],
): Promise<Refusal | null> {
	const decision = await evaluateSpendGate(db, input)
	return decision.action === 'refuse' ? decision.refusal : null
}

/** The org's markup in basis points. */
export async function markupBps(db: Db, orgId: string): Promise<number> {
	const [row] = await db
		.select({ bps: orgBilling.markupBps })
		.from(orgBilling)
		.where(eq(orgBilling.organizationId, orgId))
		.limit(1)
	return row?.bps ?? DEFAULT_MARKUP_BPS
}

export interface ReconcileResult {
	organizationId: string
	ledgerBaseMicroUsd: number
	gatewayMicroUsd: number | null
	balanceDriftMicroUsd: number
	status: 'ok' | 'drift'
	/** False when a run over the same window already recorded this org. */
	written: boolean
}

const RECONCILE_CHUNK = 50

/** Gateway drift tolerance: max(2 %, 10 000 µ$). */
function gatewayDrifts(ledger: number, gateway: number) {
	const gap = Math.abs(ledger - gateway)
	return gap > 10_000 && gap * 100 > 2 * Math.max(ledger, gateway)
}

/**
 * One reconcile run over [windowStart, windowEnd) for each org with entries in it: the balance invariant
 * (balance = Σ entries) and the model cost the ledger recorded against AI Gateway's cost for the same orgs.
 * `gatewayCosts` returns base micro-USD by org, or null when the gateway cannot be asked. Drift is recorded,
 * never corrected. A re-run over the same window writes nothing new.
 */
export async function reconcile(
	db: Db,
	input: {
		windowStart: Date
		windowEnd: Date
		gatewayCosts: (orgIds: string[]) => Promise<Map<string, number> | null>
	},
): Promise<ReconcileResult[]> {
	const { windowStart, windowEnd } = input
	const inWindow = and(gte(ledgerEntries.at, windowStart), lt(ledgerEntries.at, windowEnd))
	const active = await db
		.selectDistinct({ orgId: ledgerEntries.organizationId })
		.from(ledgerEntries)
		.where(inWindow)
	const orgIds = active.map((r) => r.orgId)
	if (orgIds.length === 0) return []
	const chunks: string[][] = []
	// D1 binds at most 100 parameters per statement.
	for (let i = 0; i < orgIds.length; i += RECONCILE_CHUNK) {
		chunks.push(orgIds.slice(i, i + RECONCILE_CHUNK))
	}
	const [gateway, chunkResults] = await Promise.all([
		input.gatewayCosts(orgIds).catch((error: unknown) => {
			console.error('Reconcile: AI Gateway analytics unavailable', error)
			return null
		}),
		Promise.all(
			chunks.map((chunk) =>
				db.batch([
					db
						.select({ orgId: ledgerEntries.organizationId, base: sum(ledgerEntries.baseMicroUsd) })
						.from(ledgerEntries)
						.where(
							and(
								inWindow,
								eq(ledgerEntries.kind, 'charge'),
								inArray(ledgerEntries.meter, ['tokens', 'compaction']),
								inArray(ledgerEntries.organizationId, chunk),
							),
						)
						.groupBy(ledgerEntries.organizationId),
					// One statement reads the balance and Σ entries from the same snapshot, so a charge posted meanwhile
					// cannot show as drift.
					db
						.select({
							orgId: orgBilling.organizationId,
							drift: sql<number>`"org_billing"."balance_micro_usd" - coalesce((select sum(le.micro_usd) from ledger_entries le where le.organization_id = "org_billing"."organization_id"), 0)`,
						})
						.from(orgBilling)
						.where(inArray(orgBilling.organizationId, chunk)),
				]),
			),
		),
	])
	const baseBy = new Map<string, string | null>()
	const driftBy = new Map<string, number>()
	for (const [chunkBases, chunkDrifts] of chunkResults) {
		for (const row of chunkBases) baseBy.set(row.orgId, row.base)
		for (const row of chunkDrifts) driftBy.set(row.orgId, row.drift)
	}
	const results: ReconcileResult[] = orgIds.map((orgId) => {
		const ledgerBase = Number(baseBy.get(orgId) ?? 0)
		// An org with entries but no billing row has no cached balance at all: that is drift too.
		const missing = !driftBy.has(orgId)
		const drift = Number(driftBy.get(orgId) ?? 0)
		const gatewayCost = gateway ? (gateway.get(orgId) ?? 0) : null
		const bad =
			missing || drift !== 0 || (gatewayCost !== null && gatewayDrifts(ledgerBase, gatewayCost))
		return {
			organizationId: orgId,
			ledgerBaseMicroUsd: ledgerBase,
			gatewayMicroUsd: gatewayCost,
			balanceDriftMicroUsd: drift,
			status: bad ? 'drift' : 'ok',
			written: false,
		}
	})
	const writes = await db.batch(
		results.map((r) =>
			db
				.insert(reconcileRuns)
				.values({
					id: crypto.randomUUID(),
					windowStart,
					windowEnd,
					organizationId: r.organizationId,
					ledgerBaseMicroUsd: r.ledgerBaseMicroUsd,
					gatewayMicroUsd: r.gatewayMicroUsd ?? 0,
					gatewayChecked: r.gatewayMicroUsd !== null,
					balanceDriftMicroUsd: r.balanceDriftMicroUsd,
					status: r.status,
				})
				.onConflictDoNothing(),
		) as [never, ...never[]],
	)
	results.forEach((r, i) => {
		r.written = (writes[i] as unknown as D1Result).meta.changes === 1
		if (r.written && r.status === 'drift')
			console.error(
				`Reconcile drift for org ${r.organizationId}: balance off by ${r.balanceDriftMicroUsd} µ$, ledger ${r.ledgerBaseMicroUsd} µ$ vs gateway ${r.gatewayMicroUsd ?? 'unchecked'} µ$`,
			)
	})
	return results
}

const CATALOG_PRICE_CHUNK = 90

/** Catalog prices for the given model ids (integer micro-USD per the catalog's unit); unpriced ids are absent. */
export async function catalogPrices(db: Db, ids: readonly string[]) {
	const prices = new Map<string, Record<string, number>>()
	if (ids.length === 0) return prices
	const uniqueIds = ids.length === 1 ? [ids[0]] : [...new Set(ids)]
	if (uniqueIds.length <= CATALOG_PRICE_CHUNK) {
		const rows = await db
			.select({ id: modelCatalog.id, price: modelCatalog.price })
			.from(modelCatalog)
			.where(inArray(modelCatalog.id, uniqueIds))
		for (const r of rows) {
			if (r.price) prices.set(r.id, r.price)
		}
		return prices
	}
	const chunks: string[][] = []
	for (let i = 0; i < uniqueIds.length; i += CATALOG_PRICE_CHUNK) {
		chunks.push(uniqueIds.slice(i, i + CATALOG_PRICE_CHUNK))
	}
	const batches = await Promise.all(
		chunks.map((chunk) =>
			db
				.select({ id: modelCatalog.id, price: modelCatalog.price })
				.from(modelCatalog)
				.where(inArray(modelCatalog.id, chunk)),
		),
	)
	for (const rows of batches) {
		for (const r of rows) {
			if (r.price) prices.set(r.id, r.price)
		}
	}
	return prices
}
