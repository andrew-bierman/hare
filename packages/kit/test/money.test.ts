import { describe, expect, it } from 'vitest'
import {
	assertMicro,
	baseMicroUsd,
	centsToMicroUsd,
	chargeMicroUsd,
	dayStart,
	estimateToMicroUsd,
	exactCost,
	formatCapReset,
	formatMicroUsd,
	microUsdToCents,
	microUsdToUsd,
	nextDayStart,
	tokenCost,
	usdToMicroUsd,
} from '../src'

const price = { input: 11_000, cachedInput: 11_000, output: 11_000 }

describe('money', () => {
	it('rounds up once per entry: a 1-token step at $0.011/M costs 1 µ$, never 0', () => {
		const cost = tokenCost({ input: 1, cachedInput: 0, output: 0 }, price)
		expect(baseMicroUsd(cost)).toBe(1)
		expect(chargeMicroUsd(cost, 10_000)).toBe(1)
	})

	it('applies markup in basis points with one ceil: 12 500 bps on 3 µ$ is 4 µ$', () => {
		expect(chargeMicroUsd(exactCost([{ qty: 3, price: 1, per: 1 }]), 12_500)).toBe(4)
	})

	it('sums token classes exactly before rounding', () => {
		// 400k uncached at 0.1 $/M + 600k cached at 0.01 $/M + 1k output at 0.4 $/M = 40 000 + 6 000 + 400 µ$
		const cost = tokenCost(
			{ input: 1_000_000, cachedInput: 600_000, output: 1_000 },
			{ input: 100_000, cachedInput: 10_000, output: 400_000 },
		)
		expect(baseMicroUsd(cost)).toBe(46_400)
		expect(chargeMicroUsd(cost, 12_500)).toBe(58_000)
	})

	it('charges cache writes at the input rate when no cache-write rate is known', () => {
		// 500k uncached at 100k µ$/M + 200k cached at 10k µ$/M + 300k written at
		// the input rate (100k µ$/M, not the cached rate) = 50_000 + 2_000 + 30_000 µ$.
		const cost = tokenCost(
			{ input: 1_000_000, cachedInput: 200_000, output: 0, cacheWrite: 300_000 },
			{ input: 100_000, cachedInput: 10_000, output: 1_000_000 },
		)
		expect(baseMicroUsd(cost)).toBe(82_000)
	})

	it('throws on a float or unsafe input', () => {
		expect(() => assertMicro(1.5)).toThrow(RangeError)
		expect(() => exactCost([{ qty: 0.5, price: 1, per: 1 }])).toThrow(RangeError)
		expect(() => chargeMicroUsd(exactCost([{ qty: 1, price: 1, per: 1 }]), 1.1)).toThrow(RangeError)
		expect(() => assertMicro(2 ** 53)).toThrow(RangeError)
	})

	it('converts Unified Billing cents to micro-USD and back, never reading cents as dollars', () => {
		expect(centsToMicroUsd(1250)).toBe(12_500_000) // $12.50
		expect(centsToMicroUsd('1250')).toBe(12_500_000)
		expect(centsToMicroUsd('0.0001')).toBe(1)
		expect(centsToMicroUsd(1)).toBe(10_000)
		expect(microUsdToCents(12_500_000)).toBe('1250')
		expect(microUsdToCents(1)).toBe('0.0001')
		expect(microUsdToCents(-10_000)).toBe('-1')
		for (const cents of ['0', '1', '99', '1250', '123456.7891']) {
			expect(microUsdToCents(centsToMicroUsd(cents))).toBe(cents)
		}
		// A dollar amount and a cent amount of the same digits differ by 100×.
		expect(usdToMicroUsd('12.5')).toBe(centsToMicroUsd('1250'))
		expect(() => centsToMicroUsd('0.00001')).toThrow(RangeError)
	})

	it('parses USD decimals exactly, including floats with binary noise', () => {
		expect(usdToMicroUsd(0.0077)).toBe(7_700)
		expect(usdToMicroUsd('0.011')).toBe(11_000)
		expect(usdToMicroUsd(5)).toBe(5_000_000)
		expect(microUsdToUsd(1_500_000)).toBe('1.5')
		expect(() => usdToMicroUsd(0.0000012)).toThrow(RangeError)
		expect(estimateToMicroUsd(0.0000012)).toBe(1)
		expect(estimateToMicroUsd('0.0000015')).toBe(2)
		expect(estimateToMicroUsd(1.25e-7)).toBe(0)
	})

	it('formats a charge with enough digits to show it is not zero, rounding half-even', () => {
		expect(formatMicroUsd(1_234_567)).toBe('$1.23')
		expect(formatMicroUsd(25_000)).toBe('$0.02')
		expect(formatMicroUsd(35_000)).toBe('$0.04')
		expect(formatMicroUsd(1_234)).toBe('$0.0012')
		expect(formatMicroUsd(3)).toBe('$0.000003')
		expect(formatMicroUsd(0)).toBe('$0.000000')
	})
})

describe('dayStart', () => {
	it('is local midnight in the zone, including on DST change days', () => {
		// US DST starts 2026-03-08 (a 23-hour day) and ends 2026-11-01 (a 25-hour day) in New York.
		const ny = 'America/New_York'
		expect(dayStart(Date.parse('2026-03-09T03:30:00Z'), ny)).toBe(
			Date.parse('2026-03-08T05:00:00Z'),
		)
		expect(dayStart(Date.parse('2026-03-09T04:30:00Z'), ny)).toBe(
			Date.parse('2026-03-09T04:00:00Z'),
		)
		expect(dayStart(Date.parse('2026-11-02T04:30:00Z'), ny)).toBe(
			Date.parse('2026-11-01T04:00:00Z'),
		)
		expect(dayStart(Date.parse('2026-12-21T12:00:00Z'), 'UTC')).toBe(
			Date.parse('2026-12-21T00:00:00Z'),
		)
		expect(dayStart(Date.parse('2026-12-21T12:00:00Z'), 'Asia/Kolkata')).toBe(
			Date.parse('2026-12-20T18:30:00Z'),
		)
	})

	it.each([
		['America/Santiago', '2026-09-06T04:00:00Z'],
		['America/Havana', '2026-03-08T05:00:00Z'],
		['Atlantic/Azores', '2026-03-29T01:00:00Z'],
	])('is the clock change where DST skips midnight (%s)', (timeZone, start) => {
		const at = Date.parse(start)
		expect(dayStart(at + 12 * 3_600_000, timeZone)).toBe(at)
		expect(dayStart(at, timeZone)).toBe(at)
		expect(dayStart(at - 1000, timeZone)).toBe(at - 24 * 3_600_000)
	})
})

describe('nextDayStart and formatCapReset', () => {
	it('computes the next local midnight across DST and formats the countdown', () => {
		const ny = 'America/New_York'
		// On spring-forward day 2026-03-08 (23h long), next midnight is 2026-03-09T04:00:00Z.
		expect(nextDayStart(Date.parse('2026-03-08T12:00:00Z'), ny)).toBe(
			Date.parse('2026-03-09T04:00:00Z'),
		)
		// On fall-back day 2026-11-01 (25h long), next midnight is 2026-11-02T05:00:00Z.
		expect(nextDayStart(Date.parse('2026-11-01T12:00:00Z'), ny)).toBe(
			Date.parse('2026-11-02T05:00:00Z'),
		)
		expect(formatCapReset(ny, Date.parse('2026-12-21T23:45:00Z'))).toBe(
			'Resets at midnight America/New_York (in 5h 15m)',
		)
	})
})
