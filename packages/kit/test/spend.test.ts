import { describe, expect, it, vi } from 'vitest'
import {
	answeringModel,
	dayKey,
	dayStart,
	gatewayLogIdOf,
	isTimeZone,
	nextDayStart,
	recentDays,
	stepCost,
	tokenQty,
	usageOf,
} from '../src/spend'

describe('step usage', () => {
	it("reads the AI SDK's usage, preferring cache-read details", () => {
		expect(
			usageOf({ inputTokens: 1000, outputTokens: 50, inputTokenDetails: { cacheReadTokens: 400 } }),
		).toEqual({ input: 1000, cachedInput: 400, output: 50, cacheWrite: 0 })
		expect(
			usageOf({
				inputTokens: 1000,
				outputTokens: 10,
				inputTokenDetails: { cacheReadTokens: 100, cacheWriteTokens: 250 },
			}),
		).toEqual({ input: 1000, cachedInput: 100, output: 10, cacheWrite: 250 })
		expect(usageOf({ inputTokens: 10, cachedInputTokens: 4 })).toEqual({
			input: 10,
			cachedInput: 4,
			output: 0,
			cacheWrite: 0,
		})
	})

	it('counts missing, negative or non-numeric values as 0 and never caches more than the input', () => {
		expect(usageOf(undefined)).toEqual({ input: 0, cachedInput: 0, output: 0, cacheWrite: 0 })
		expect(usageOf({ inputTokens: -5, outputTokens: Number.NaN })).toEqual({
			input: 0,
			cachedInput: 0,
			output: 0,
			cacheWrite: 0,
		})
		expect(usageOf({ inputTokens: 10, cachedInputTokens: 50 }).cachedInput).toBe(10)
	})

	it('prices uncached, cached and output tokens per million', () => {
		const price = { input: 0.3, cachedInput: 0.006, output: 1.2 }
		const cost = stepCost(
			{ input: 1_000_000, cachedInput: 500_000, output: 100_000, cacheWrite: 0 },
			price,
		)
		expect(cost).toBeCloseTo(0.5 * 0.3 + 0.5 * 0.006 + 0.1 * 1.2, 12)
		expect(stepCost({ input: 1, cachedInput: 0, output: 1, cacheWrite: 0 }, undefined)).toBeNull()
	})

	it('charges cache writes at the cache-write rate when one is known', () => {
		const price = { input: 1, cachedInput: 0.1, output: 1, cacheWrite: 0.5 }
		const usage = { input: 1_000_000, cachedInput: 200_000, output: 0, cacheWrite: 300_000 }
		expect(stepCost(usage, price)).toBeCloseTo(0.5 * 1 + 0.2 * 0.1 + 0.3 * 0.5, 12)
		expect(
			stepCost({ ...usage, cacheWrite: 0 }, { input: 1, cachedInput: 0.1, output: 1 }),
		).toBeCloseTo(0.8 * 1 + 0.2 * 0.1, 12)
	})

	it('charges cache writes at the input rate when no cache-write rate is known', () => {
		// No cacheWrite on the price: writes must not fall back to the cached-input
		// rate (0.1), which would undercharge 10x vs the input rate (1).
		const usage = { input: 1_000_000, cachedInput: 200_000, output: 0, cacheWrite: 300_000 }
		expect(stepCost(usage, { input: 1, cachedInput: 0.1, output: 1 })).toBeCloseTo(
			0.5 * 1 + 0.2 * 0.1 + 0.3 * 1,
			12,
		)
	})

	it('names the model AI Gateway says answered', () => {
		expect(answeringModel({ cloudflare: { model: '@cf/google/gemma-4-26b-a4b-it' } })).toBe(
			'@cf/google/gemma-4-26b-a4b-it',
		)
		expect(answeringModel({ cloudflare: { model: '' } })).toBeUndefined()
		expect(answeringModel(undefined)).toBeUndefined()
	})

	it('reads the AI Gateway log id from provider metadata', () => {
		expect(gatewayLogIdOf({ cloudflare: { logId: 'log-abc-123' } })).toBe('log-abc-123')
		expect(gatewayLogIdOf({ cloudflare: { logId: '' } })).toBeUndefined()
		expect(gatewayLogIdOf(undefined)).toBeUndefined()
	})
})

describe('days', () => {
	it('starts a new day at midnight in the given timezone', () => {
		// 23:30 on Jan 14 and 00:30 on Jan 15 in Chicago; both Jan 15 in UTC.
		const lateEvening = Date.UTC(2025, 0, 15, 5, 30)
		const afterMidnight = Date.UTC(2025, 0, 15, 6, 30)
		expect(dayKey(lateEvening, 'America/Chicago')).toBe('2025-01-14')
		expect(dayKey(afterMidnight, 'America/Chicago')).toBe('2025-01-15')
		expect(dayKey(lateEvening, 'UTC')).toBe('2025-01-15')
	})

	it('knows real timezones', () => {
		expect(isTimeZone('Europe/Berlin')).toBe(true)
		expect(isTimeZone('Mars/Olympus_Mons')).toBe(false)
	})
})

describe('recentDays', () => {
	it('lists whole local days across a DST change, oldest first', () => {
		// Clocks went forward in New York on 8 March 2026, so that day was 23 hours long.
		const { days, start } = recentDays({
			now: Date.UTC(2026, 2, 9, 16),
			timeZone: 'America/New_York',
			count: 3,
		})
		expect(days).toEqual(['2026-03-07', '2026-03-08', '2026-03-09'])
		expect(new Date(start).toISOString()).toBe('2026-03-07T05:00:00.000Z')
	})

	it('caches Intl.DateTimeFormat instances per timezone and uses zero-Intl UTC fast paths', () => {
		const spy = vi.spyOn(Intl, 'DateTimeFormat')
		try {
			const ts = Date.UTC(2026, 6, 15, 16, 30)
			expect(isTimeZone('UTC')).toBe(true)
			expect(isTimeZone('Etc/UTC')).toBe(true)
			expect(dayKey(ts, 'UTC')).toBe('2026-07-15')
			expect(dayKey(ts, 'Etc/UTC')).toBe('2026-07-15')
			expect(dayStart(ts, 'UTC')).toBe(Date.UTC(2026, 6, 15, 0, 0))
			expect(nextDayStart(ts, 'UTC')).toBe(Date.UTC(2026, 6, 16, 0, 0))
			expect(dayStart(-1, 'UTC')).toBe(Date.UTC(1969, 11, 31, 0, 0))
			expect(spy).not.toHaveBeenCalled()

			const tz = 'Pacific/Auckland'
			const { days } = recentDays({ now: ts, timeZone: tz, count: 14 })
			expect(days).toHaveLength(14)
			const callsAfterFirst = spy.mock.calls.length
			expect(callsAfterFirst).toBeLessThanOrEqual(2)

			recentDays({ now: ts, timeZone: tz, count: 14 })
			expect(isTimeZone(tz)).toBe(true)
			expect(spy.mock.calls.length).toBe(callsAfterFirst)
		} finally {
			spy.mockRestore()
		}
	})
})

describe('tokenQty', () => {
	it('names a step\'s token counts for the ledger', () => {
		expect(
			tokenQty(
				usageOf({
					inputTokens: 100,
					outputTokens: 20,
					inputTokenDetails: { cacheReadTokens: 40, cacheWriteTokens: 10 },
				}),
			),
		).toEqual({ inputTokens: 100, cachedInputTokens: 40, cacheWriteTokens: 10, outputTokens: 20 })
	})
})
