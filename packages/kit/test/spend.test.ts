import { describe, expect, it } from 'vitest'
import { answeringModel, dayKey, gatewayLogIdOf, isTimeZone, stepCost, usageOf } from '../src/spend'

describe('step usage', () => {
	it("reads the AI SDK's usage, preferring cache-read details", () => {
		expect(
			usageOf({ inputTokens: 1000, outputTokens: 50, inputTokenDetails: { cacheReadTokens: 400 } }),
		).toEqual({ input: 1000, cachedInput: 400, output: 50 })
		expect(usageOf({ inputTokens: 10, cachedInputTokens: 4 })).toEqual({
			input: 10,
			cachedInput: 4,
			output: 0,
		})
	})

	it('counts missing, negative or non-numeric values as 0 and never caches more than the input', () => {
		expect(usageOf(undefined)).toEqual({ input: 0, cachedInput: 0, output: 0 })
		expect(usageOf({ inputTokens: -5, outputTokens: Number.NaN })).toEqual({
			input: 0,
			cachedInput: 0,
			output: 0,
		})
		expect(usageOf({ inputTokens: 10, cachedInputTokens: 50 }).cachedInput).toBe(10)
	})

	it('prices uncached, cached and output tokens per million', () => {
		const price = { input: 0.3, cachedInput: 0.006, output: 1.2 }
		const cost = stepCost({ input: 1_000_000, cachedInput: 500_000, output: 100_000 }, price)
		expect(cost).toBeCloseTo(0.5 * 0.3 + 0.5 * 0.006 + 0.1 * 1.2, 12)
		expect(stepCost({ input: 1, cachedInput: 0, output: 1 }, undefined)).toBeNull()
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
