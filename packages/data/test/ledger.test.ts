// The ledger tested like money (plan §6 "A5 test list"), against real D1 in workerd.
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { chargeMicroUsd, exactCost } from '@hare/kit'
import { eq } from 'drizzle-orm'
import * as fc from 'fast-check'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
	adjust,
	charge,
	createDb,
	evaluateSpendGate,
	grant,
	reconcile,
	setCaps,
	setOrgTimezone,
	spendGate,
	suspend,
} from '../src'
import { organization } from '../src/auth-schema'
import { agents, ledgerEntries, orgBilling, reconcileRuns } from '../src/schema'

const db = createDb(env.DB)
const touched = new Set<string>()

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
})

/** A fresh org with a billing row and one agent. */
async function newOrg(balance = 0) {
	const orgId = `org-${crypto.randomUUID()}`
	const agentId = `agent-${crypto.randomUUID()}`
	touched.add(orgId)
	await db.insert(organization).values({ id: orgId, name: 'O', slug: orgId, createdAt: new Date() })
	await db.insert(orgBilling).values({ organizationId: orgId })
	await db
		.insert(agents)
		.values({ id: agentId, organizationId: orgId, name: 'A', templateId: 'assistant' })
	if (balance > 0)
		await grant(db, { orgId, ref: `grant:${crypto.randomUUID()}`, microUsd: balance })
	return { orgId, agentId }
}

const balanceOf = async (orgId: string) =>
	(
		await db
			.select({ b: orgBilling.balanceMicroUsd })
			.from(orgBilling)
			.where(eq(orgBilling.organizationId, orgId))
	)[0]!.b

const entriesOf = (orgId: string) =>
	db.select().from(ledgerEntries).where(eq(ledgerEntries.organizationId, orgId))

/** Balance invariant, after every test: the cached balance equals Σ entries for each org touched. */
afterEach(async () => {
	try {
		for (const orgId of touched) {
			const sum = (await entriesOf(orgId)).reduce((s, e) => s + e.microUsd, 0)
			expect(await balanceOf(orgId)).toBe(sum)
		}
	} finally {
		touched.clear()
	}
})

const step = (orgId: string, ref: string, amount = 100) =>
	charge(db, {
		orgId,
		ref,
		chargeMicroUsd: amount,
		baseMicroUsd: Math.floor(amount / 2),
		meter: 'tokens',
	})

describe('idempotent replay', () => {
	it('charges the same step once, sequentially and in parallel', async () => {
		const { orgId } = await newOrg(10_000)
		expect(await step(orgId, `${orgId}:t1:0:tokens`)).toBe(true)
		expect(await step(orgId, `${orgId}:t1:0:tokens`)).toBe(false)
		const parallel = await Promise.all([
			step(orgId, `${orgId}:t2:0:tokens`),
			step(orgId, `${orgId}:t2:0:tokens`),
		])
		expect(parallel.filter(Boolean)).toHaveLength(1)
		expect(await entriesOf(orgId)).toHaveLength(3)
		expect(await balanceOf(orgId)).toBe(10_000 - 200)
	})

	it('grants a replayed grant ref once', async () => {
		const { orgId } = await newOrg()
		const ref = `grant:${crypto.randomUUID()}`
		expect(await grant(db, { orgId, ref, microUsd: 5_000 })).toBe(true)
		expect(await grant(db, { orgId, ref, microUsd: 5_000 })).toBe(false)
		expect(await balanceOf(orgId)).toBe(5_000)
	})
})

describe('concurrency', () => {
	it('loses no update with 20 charges from 5 threads, and never crosses orgs', async () => {
		const a = await newOrg(1_000_000)
		const b = await newOrg(1_000_000)
		await Promise.all(
			Array.from({ length: 5 }, (_, thread) =>
				Promise.all(
					Array.from({ length: 4 }, (_, n) =>
						Promise.all([
							step(a.orgId, `${a.orgId}:th${thread}:${n}:tokens`, 10 + n),
							step(b.orgId, `${b.orgId}:th${thread}:${n}:tokens`, 1),
						]),
					),
				),
			),
		)
		expect(await entriesOf(a.orgId)).toHaveLength(21)
		expect(await balanceOf(a.orgId)).toBe(1_000_000 - 5 * (10 + 11 + 12 + 13))
		expect(await balanceOf(b.orgId)).toBe(1_000_000 - 20)
	})
})

describe('append-only', () => {
	it('aborts UPDATE and DELETE; an adjust entry corrects a charge and the balance follows', async () => {
		const { orgId } = await newOrg(1_000)
		await step(orgId, `${orgId}:t:0:tokens`, 300)
		const [wrong] = (await entriesOf(orgId)).filter((e) => e.kind === 'charge')
		await expect(
			env.DB.prepare('update ledger_entries set micro_usd = 0 where id = ?').bind(wrong!.id).run(),
		).rejects.toThrow()
		await expect(
			env.DB.prepare('delete from ledger_entries where id = ?').bind(wrong!.id).run(),
		).rejects.toThrow()
		await adjust(db, { orgId, ref: `adjust:${wrong!.id}`, microUsd: 200, adjusts: wrong!.id })
		expect(await balanceOf(orgId)).toBe(900)
	})
})

describe('gate and caps', () => {
	const at = Date.parse('2026-12-21T15:00:00Z')
	const gate = (o: { orgId: string; agentId: string }, cap: number | null = null) =>
		spendGate(db, { ...o, agentCapMicroUsd: cap, now: at })
	const spend = (o: { orgId: string; agentId: string }, amount: number, when = at - 1000) =>
		charge(db, {
			orgId: o.orgId,
			agentId: o.agentId,
			ref: `${o.orgId}:${crypto.randomUUID()}:0:tokens`,
			chargeMicroUsd: amount,
			baseMicroUsd: amount,
			meter: 'tokens',
			at: new Date(when),
		})

	it('refuses a zero balance, a suspended org and a suspended agent', async () => {
		const o = await newOrg()
		expect((await gate(o))?.code).toBe('no_balance')
		await grant(db, { orgId: o.orgId, ref: `grant:${crypto.randomUUID()}`, microUsd: 10 })
		expect(await gate(o)).toBeNull()
		await suspend(db, { agentId: o.agentId, suspended: true })
		expect((await gate(o))?.code).toBe('agent_suspended')
		await suspend(db, { orgId: o.orgId, suspended: true })
		expect((await gate(o))?.code).toBe('org_suspended')
	})

	it('refuses exactly at the cap and allows one micro-USD below, for the org and agent caps alone', async () => {
		const o = await newOrg(1_000_000)
		await spend(o, 999)
		expect(await gate(o, 1_000)).toBeNull()
		await spend(o, 1)
		expect((await gate(o, 1_000))?.code).toBe('agent_cap')
		expect(await gate(o, null)).toBeNull()
		await setCaps(db, { orgId: o.orgId, dailyCapMicroUsd: 1_001 })
		expect(await gate(o)).toBeNull()
		await setCaps(db, { orgId: o.orgId, dailyCapMicroUsd: 1_000 })
		expect((await gate(o))?.code).toBe('org_cap')
		// Another agent's spend counts toward the org cap only.
		const other = { orgId: o.orgId, agentId: `agent-${crypto.randomUUID()}` }
		await setCaps(db, { orgId: o.orgId, dailyCapMicroUsd: null })
		expect(await gate(other, 1)).toBeNull()
	})

	it("counts only today's spend, with the day starting at midnight in the org's timezone for both caps", async () => {
		const o = await newOrg(1_000_000)
		const ny = 'America/New_York'
		await setOrgTimezone(db, { orgId: o.orgId, timezone: ny })
		// 2026-03-08 is 23 hours long in New York (DST starts); local midnight is 05:00Z.
		const now = Date.parse('2026-03-09T03:30:00Z')
		await spend(o, 500, Date.parse('2026-03-08T04:59:59Z'))
		const g = (cap: number) => spendGate(db, { ...o, agentCapMicroUsd: cap, now })
		expect(await g(500)).toBeNull()
		await spend(o, 500, Date.parse('2026-03-08T05:00:00Z'))
		expect((await g(500))?.code).toBe('agent_cap')
		// Org cap uses the exact same org timezone boundary.
		await setCaps(db, { orgId: o.orgId, dailyCapMicroUsd: 500 })
		expect((await g(10_000))?.code).toBe('org_cap')
		// In UTC the same two instants fall on one day: both count.
		await setCaps(db, { orgId: o.orgId, dailyCapMicroUsd: null })
		await setOrgTimezone(db, { orgId: o.orgId, timezone: 'UTC' })
		expect(
			(
				await spendGate(db, {
					...o,
					agentCapMicroUsd: 1_000,
					now: Date.parse('2026-03-08T12:00:00Z'),
				})
			)?.code,
		).toBe('agent_cap')
		await expect(
			setOrgTimezone(db, { orgId: o.orgId, timezone: 'Mars/Olympus_Mons' }),
		).rejects.toThrow(RangeError)
	})
})

describe('reconcile', () => {
	const windowStart = new Date('2026-12-21T10:00:00Z')
	const windowEnd = new Date('2026-12-21T11:00:00Z')
	const inWindow = new Date('2026-12-21T10:30:00Z')

	async function orgWithSpend(base: number) {
		const o = await newOrg(1_000_000)
		await charge(db, {
			orgId: o.orgId,
			ref: `${o.orgId}:t:0:tokens`,
			chargeMicroUsd: Math.ceil(base * 1.25),
			baseMicroUsd: base,
			meter: 'tokens',
			at: inWindow,
		})
		return o.orgId
	}
	const run = (costs: Record<string, number> | null) =>
		reconcile(db, {
			windowStart,
			windowEnd,
			gatewayCosts: async () => (costs ? new Map(Object.entries(costs)) : null),
		})
	const mine = (results: Awaited<ReturnType<typeof run>>, orgId: string) =>
		results.find((r) => r.organizationId === orgId)!

	it('records ok for equal sums, drift for a 5% gap, and no duplicate row on a re-run', async () => {
		const same = await orgWithSpend(1_000_000)
		const gap = await orgWithSpend(1_000_000)
		const first = await run({ [same]: 1_000_000, [gap]: 1_050_000 })
		expect(mine(first, same)).toMatchObject({ status: 'ok', written: true })
		expect(mine(first, gap)).toMatchObject({ status: 'drift', written: true })
		const again = await run({ [same]: 1_000_000, [gap]: 1_050_000 })
		expect(mine(again, same).written).toBe(false)
		const rows = await db.select().from(reconcileRuns).where(eq(reconcileRuns.organizationId, same))
		expect(rows).toHaveLength(1)
	})

	it('records drift on the balance invariant when the cached balance is corrupted', async () => {
		const orgId = await orgWithSpend(1_000)
		await db
			.update(orgBilling)
			.set({ balanceMicroUsd: 7 })
			.where(eq(orgBilling.organizationId, orgId))
		const result = mine(await run({ [orgId]: 1_000 }), orgId)
		expect(result.status).toBe('drift')
		expect(result.balanceDriftMicroUsd).not.toBe(0)
		// Put it back so the shared invariant check passes; reconcile never corrects it itself.
		await db
			.update(orgBilling)
			.set({ balanceMicroUsd: 7 - result.balanceDriftMicroUsd })
			.where(eq(orgBilling.organizationId, orgId))
	})

	it('reconciles more orgs than one D1 statement can bind', async () => {
		const orgIds = await Promise.all(Array.from({ length: 120 }, () => orgWithSpend(10)))
		const results = await run(Object.fromEntries(orgIds.map((id) => [id, 10])))
		for (const orgId of orgIds)
			expect(mine(results, orgId)).toMatchObject({ status: 'ok', written: true })
	})

	it('marks the gateway unchecked when analytics are unavailable', async () => {
		const orgId = await orgWithSpend(1_000)
		const result = mine(await run(null), orgId)
		expect(result).toMatchObject({ status: 'ok', gatewayMicroUsd: null })
		const [row] = await db
			.select()
			.from(reconcileRuns)
			.where(eq(reconcileRuns.organizationId, orgId))
		expect(row!.gatewayChecked).toBe(false)
	})
})

describe('properties (fast-check)', () => {
	type Op =
		| { t: 'grant'; amount: number; key: number }
		| { t: 'charge'; tokens: number; price: number; markup: number; key: number }
		| { t: 'adjust'; amount: number; key: number }

	const op: fc.Arbitrary<Op> = fc.oneof(
		fc.record({
			t: fc.constant('grant' as const),
			amount: fc.integer({ min: 1, max: 10_000_000 }),
			key: fc.nat(5),
		}),
		fc.record({
			t: fc.constant('charge' as const),
			tokens: fc.integer({ min: 0, max: 200_000 }),
			price: fc.integer({ min: 0, max: 5_000_000 }),
			markup: fc.integer({ min: 10_000, max: 30_000 }),
			key: fc.nat(5),
		}),
		fc.record({
			t: fc.constant('adjust' as const),
			amount: fc.integer({ min: -5_000, max: 5_000 }),
			key: fc.nat(5),
		}),
	)

	it('keeps balance = Σ entries, refs unique, integer amounts, and charges within 1 µ$ of exact', async () => {
		await fc.assert(
			fc.asyncProperty(fc.array(op, { minLength: 1, maxLength: 12 }), async (ops) => {
				const { orgId } = await newOrg()
				const run = ops.map(async (o) => {
					// Small key space, so replays of the same ref happen and run concurrently.
					const ref = `${orgId}:${o.t}:${o.key}`
					if (o.t === 'grant') return grant(db, { orgId, ref, microUsd: o.amount })
					if (o.t === 'adjust') return adjust(db, { orgId, ref, microUsd: o.amount, adjusts: 'x' })
					const cost = exactCost([{ qty: o.tokens, price: o.price, per: 1_000_000 }])
					const amount = chargeMicroUsd(cost, o.markup)
					const exact = (o.tokens * o.price * o.markup) / (1_000_000 * 10_000)
					expect(amount).toBeGreaterThanOrEqual(exact - 1e-9)
					expect(amount).toBeLessThan(exact + 1)
					return charge(db, {
						orgId,
						ref,
						chargeMicroUsd: amount,
						baseMicroUsd: 0,
						meter: 'tokens',
					})
				})
				await Promise.all(run)
				const entries = await entriesOf(orgId)
				expect(new Set(entries.map((e) => e.ref)).size).toBe(entries.length)
				for (const e of entries) expect(Number.isSafeInteger(e.microUsd)).toBe(true)
				expect(await balanceOf(orgId)).toBe(entries.reduce((s, e) => s + e.microUsd, 0))
			}),
			{ numRuns: 25 },
		)
	})

	it('markup is monotonic in base cost', async () => {
		await fc.assert(
			fc.property(
				fc.integer({ min: 0, max: 1e9 }),
				fc.integer({ min: 0, max: 1e9 }),
				fc.integer({ min: 0, max: 50_000 }),
				(a, b, bps) => {
					const [lo, hi] = a <= b ? [a, b] : [b, a]
					const c = (n: number) => chargeMicroUsd(exactCost([{ qty: n, price: 1, per: 1 }]), bps)
					expect(c(lo)).toBeLessThanOrEqual(c(hi))
				},
			),
		)
	})

	it('bounds the overdraft by one step per in-flight turn', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.integer({ min: 1, max: 5 }),
				fc.integer({ min: 1, max: 1_000 }),
				fc.integer({ min: 0, max: 2_000 }),
				async (turns, maxStep, start) => {
					const { orgId, agentId } = await newOrg(start)
					// Each turn runs steps while the gate allows; a step's charge lands after it runs.
					await Promise.all(
						Array.from({ length: turns }, async (_, t) => {
							for (let s = 0; s < 10; s++) {
								const refused = await spendGate(db, {
									orgId,
									agentId,
									agentCapMicroUsd: null,
								})
								if (refused) return
								await step(orgId, `${orgId}:${t}:${s}:tokens`, maxStep)
							}
						}),
					)
					expect(await balanceOf(orgId)).toBeGreaterThanOrEqual(-(turns * maxStep))
				},
			),
			{ numRuns: 15 },
		)
	})

	it('records parent_agent_id on sub-agent charges', async () => {
		const { orgId, agentId: parentId } = await newOrg(1_000)
		const childId = `agent-${crypto.randomUUID()}`
		await db
			.insert(agents)
			.values({ id: childId, organizationId: orgId, name: 'Child', templateId: 'assistant' })
		await charge(db, {
			orgId,
			agentId: childId,
			parentAgentId: parentId,
			userId: 'user-1',
			ref: `${orgId}:sub:${childId}:0:tokens`,
			chargeMicroUsd: 25,
			baseMicroUsd: 20,
			meter: 'tokens',
		})
		const [entry] = await entriesOf(orgId).then((rows) => rows.filter((r) => r.kind === 'charge'))
		expect(entry?.agentId).toBe(childId)
		expect(entry?.parentAgentId).toBe(parentId)
	})

	it("counts a parent's sub-agent spend against the parent's cap, not a sibling's", async () => {
		const o = await newOrg(1_000_000)
		const childId = `agent-${crypto.randomUUID()}`
		await db
			.insert(agents)
			.values({ id: childId, organizationId: o.orgId, name: 'Child', templateId: 'assistant' })
		await charge(db, {
			orgId: o.orgId,
			agentId: childId,
			parentAgentId: o.agentId,
			ref: `${o.orgId}:sub:${childId}:cap:tokens`,
			chargeMicroUsd: 500,
			baseMicroUsd: 500,
			meter: 'tokens',
		})
		expect((await spendGate(db, { ...o, agentCapMicroUsd: 500 }))?.code).toBe('agent_cap')
		expect(await spendGate(db, { ...o, agentCapMicroUsd: 501 })).toBeNull()
		expect(
			(await spendGate(db, { orgId: o.orgId, agentId: childId, agentCapMicroUsd: 500 }))?.code,
		).toBe('agent_cap')
	})

	it('skips no_balance in self mode while keeping hosted refusal, daily caps, and suspension', async () => {
		const o = await newOrg(0)
		expect((await spendGate(db, { ...o, agentCapMicroUsd: null, mode: 'hosted' }))?.code).toBe(
			'no_balance',
		)
		expect((await spendGate(db, { ...o, agentCapMicroUsd: null }))?.code).toBe('no_balance')
		expect(await spendGate(db, { ...o, agentCapMicroUsd: null, mode: 'self' })).toBeNull()

		// Daily caps still apply in self mode.
		await charge(db, {
			orgId: o.orgId,
			agentId: o.agentId,
			ref: `${o.orgId}:self-cap:tokens`,
			chargeMicroUsd: 100,
			baseMicroUsd: 100,
			meter: 'tokens',
		})
		expect((await spendGate(db, { ...o, agentCapMicroUsd: 100, mode: 'self' }))?.code).toBe(
			'agent_cap',
		)

		// Suspension still applies in self mode.
		await suspend(db, { orgId: o.orgId, suspended: true })
		expect((await spendGate(db, { ...o, agentCapMicroUsd: null, mode: 'self' }))?.code).toBe(
			'org_suspended',
		)
	})

	it('hard mode stops both user and event turns at the agent daily cap', async () => {
		const o = await newOrg(1_000_000)
		await charge(db, {
			orgId: o.orgId,
			agentId: o.agentId,
			ref: `${o.orgId}:hard-mode:tokens`,
			chargeMicroUsd: 500,
			baseMicroUsd: 500,
			meter: 'tokens',
		})

		expect(
			await evaluateSpendGate(db, {
				...o,
				agentCapMicroUsd: 501,
				capMode: 'hard',
				origin: 'user',
			}),
		).toEqual({ action: 'allow', downgraded: false })

		expect(
			await evaluateSpendGate(db, {
				...o,
				agentCapMicroUsd: 500,
				capMode: 'hard',
				origin: 'user',
			}),
		).toMatchObject({ action: 'refuse', refusal: { code: 'agent_cap' } })

		expect(
			await evaluateSpendGate(db, {
				...o,
				agentCapMicroUsd: 500,
				capMode: 'hard',
				origin: 'event',
			}),
		).toMatchObject({ action: 'refuse', refusal: { code: 'agent_cap' } })
	})

	it('soft_events spares user turns, downgrades event turns past the daily cap, and stops events at the hard ceiling', async () => {
		const o = await newOrg(1_000_000)
		const gate = (origin: 'user' | 'event', pendingMicroUsd = 0) =>
			evaluateSpendGate(db, {
				...o,
				agentCapMicroUsd: 500,
				capMode: 'soft_events',
				eventCeilingMicroUsd: 1_000,
				origin,
				pendingMicroUsd,
			})

		// Below daily cap: both user and event run normally.
		expect(await gate('user')).toEqual({ action: 'allow', downgraded: false })
		expect(await gate('event')).toEqual({ action: 'allow', downgraded: false })

		// Spend hits daily cap (500), still below event ceiling (1000).
		await charge(db, {
			orgId: o.orgId,
			agentId: o.agentId,
			ref: `${o.orgId}:soft-1:tokens`,
			chargeMicroUsd: 500,
			baseMicroUsd: 500,
			meter: 'tokens',
		})
		expect(await gate('user')).toEqual({ action: 'allow', downgraded: false })
		expect(await gate('event')).toEqual({ action: 'allow', downgraded: true })
		// Pending cost that crosses the ceiling stops the event turn, not the user turn.
		expect(await gate('event', 500)).toMatchObject({
			action: 'refuse',
			refusal: { code: 'agent_cap' },
		})
		expect(await gate('user', 500)).toEqual({ action: 'allow', downgraded: false })

		// Spend reaches event ceiling (1000): user still runs, event is refused.
		await charge(db, {
			orgId: o.orgId,
			agentId: o.agentId,
			ref: `${o.orgId}:soft-2:tokens`,
			chargeMicroUsd: 500,
			baseMicroUsd: 500,
			meter: 'tokens',
		})
		expect(await gate('user')).toEqual({ action: 'allow', downgraded: false })
		expect(await gate('event')).toMatchObject({
			action: 'refuse',
			refusal: { code: 'agent_cap' },
		})

		// Org cap and suspension still stop user turns in soft_events mode.
		await setCaps(db, { orgId: o.orgId, dailyCapMicroUsd: 1_000 })
		expect(await gate('user')).toMatchObject({ action: 'refuse', refusal: { code: 'org_cap' } })
		await setCaps(db, { orgId: o.orgId, dailyCapMicroUsd: null })
		await suspend(db, { agentId: o.agentId, suspended: true })
		expect(await gate('user')).toMatchObject({
			action: 'refuse',
			refusal: { code: 'agent_suspended' },
		})
	})

	it('evaluates org cap and agent cap (including parentAgentId rollup) in a single query when both apply', async () => {
		const o = await newOrg(1_000_000)
		const childId = `agent-${crypto.randomUUID()}`
		const otherId = `agent-${crypto.randomUUID()}`
		await db.insert(agents).values([
			{ id: childId, organizationId: o.orgId, name: 'Child', templateId: 'assistant' },
			{ id: otherId, organizationId: o.orgId, name: 'Other', templateId: 'assistant' },
		])
		await setCaps(db, { orgId: o.orgId, dailyCapMicroUsd: 1_000 })

		// Sub-agent charge rolls up to parent (400) + unrelated agent charge (400) = 800 org total.
		await charge(db, {
			orgId: o.orgId,
			agentId: childId,
			parentAgentId: o.agentId,
			ref: `${o.orgId}:combo-sub:tokens`,
			chargeMicroUsd: 400,
			baseMicroUsd: 400,
			meter: 'tokens',
		})
		await charge(db, {
			orgId: o.orgId,
			agentId: otherId,
			ref: `${o.orgId}:combo-other:tokens`,
			chargeMicroUsd: 400,
			baseMicroUsd: 400,
			meter: 'tokens',
		})

		// Below both org cap (1000) and parent agent cap (500) -> allowed.
		expect(
			await evaluateSpendGate(db, { orgId: o.orgId, agentId: o.agentId, agentCapMicroUsd: 500 }),
		).toEqual({ action: 'allow', downgraded: false })

		// Pending 100 crosses parent agent cap (400 + 100 >= 500) before org cap (800 + 100 < 1000).
		expect(
			await evaluateSpendGate(db, {
				orgId: o.orgId,
				agentId: o.agentId,
				agentCapMicroUsd: 500,
				pendingMicroUsd: 100,
			}),
		).toMatchObject({ action: 'refuse', refusal: { code: 'agent_cap' } })

		// Pending 200 crosses org cap (800 + 200 >= 1000) even with generous agent cap (900).
		expect(
			await evaluateSpendGate(db, {
				orgId: o.orgId,
				agentId: o.agentId,
				agentCapMicroUsd: 900,
				pendingMicroUsd: 200,
			}),
		).toMatchObject({ action: 'refuse', refusal: { code: 'org_cap' } })
	})

	it('batches org and agent lookups in evaluateSpendGate and overlaps gatewayCosts with D1 reads in reconcile', async () => {
		const o = await newOrg(50_000)
		const wStart = new Date('2026-12-22T10:00:00Z')
		const wEnd = new Date('2026-12-22T11:00:00Z')
		await charge(db, {
			orgId: o.orgId,
			ref: `${o.orgId}:overlap:0:tokens`,
			chargeMicroUsd: 1_000,
			baseMicroUsd: 800,
			meter: 'tokens',
			at: new Date('2026-12-22T10:30:00Z'),
		})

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
		const countedDb = createDb(wrappedD1)

		batchCalls = 0
		expect(
			await evaluateSpendGate(countedDb, {
				orgId: o.orgId,
				agentId: o.agentId,
				agentCapMicroUsd: null,
			}),
		).toEqual({ action: 'allow', downgraded: false })
		expect(batchCalls).toBe(1)

		let d1ChunkStartedBeforeGatewaySettled = false
		let releaseGateway!: () => void
		const gatewayGate = new Promise<void>((resolve) => {
			releaseGateway = resolve
		})
		const overlapD1 = new Proxy(env.DB, {
			get(target, prop) {
				if (prop === 'batch') {
					return (stmts: D1PreparedStatement[]) => {
						d1ChunkStartedBeforeGatewaySettled = true
						releaseGateway()
						return target.batch(stmts)
					}
				}
				const value = Reflect.get(target, prop, target)
				return typeof value === 'function' ? value.bind(target) : value
			},
		})
		const results = await reconcile(createDb(overlapD1), {
			windowStart: wStart,
			windowEnd: wEnd,
			gatewayCosts: async () => {
				await gatewayGate
				return new Map([[o.orgId, 800]])
			},
		})
		expect(d1ChunkStartedBeforeGatewaySettled).toBe(true)
		expect(results.find((r) => r.organizationId === o.orgId)).toMatchObject({
			status: 'ok',
			written: true,
		})
	})

	it('deduplicates and chunks catalogPrices safely beyond D1 parameter limits', async () => {
		const { catalogPrices } = await import('../src/ledger')
		const { modelCatalog } = await import('../src/schema')
		const idA = `test/model-a-${crypto.randomUUID()}`
		const idB = `test/model-b-${crypto.randomUUID()}`
		const now = new Date()
		await db.insert(modelCatalog).values([
			{
				id: idA,
				label: 'Model A',
				kind: 'chat',
				source: 'workers-ai',
				price: { input: 100, output: 200 },
				fetchedAt: now,
			},
			{
				id: idB,
				label: 'Model B',
				kind: 'chat',
				source: 'workers-ai',
				price: { input: 300, output: 400 },
				fetchedAt: now,
			},
		])
		// >90 unique IDs plus duplicates must chunk cleanly without hitting D1's 100-param ceiling.
		const manyIds = [
			idA,
			idA,
			...Array.from({ length: 105 }, (_, i) => `test/missing-${i}`),
			idB,
			idB,
		]
		const prices = await catalogPrices(db, manyIds)
		expect(prices.get(idA)).toEqual({ input: 100, output: 200 })
		expect(prices.get(idB)).toEqual({ input: 300, output: 400 })
		expect(prices.size).toBe(2)
	})
})
