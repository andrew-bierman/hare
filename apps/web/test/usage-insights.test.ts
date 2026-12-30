import { describe, expect, it } from 'vitest'
import {
	computeDailyCapProgress,
	dailySeriesToCsv,
	formatCompactUsdTick,
	rankAgentSpendToday,
	summarizeDailySeries,
} from '../src/lib/usage-insights'

describe('summarizeDailySeries and dailySeriesToCsv', () => {
	it('computes total, average, activeDays, and peak in a single pass', () => {
		expect(summarizeDailySeries([])).toEqual({
			total: 0,
			average: 0,
			activeDays: 0,
			peak: null,
		})

		const series = [
			{ date: '2026-07-01', value: 0, label: '0 tokens' },
			{ date: '2026-07-02', value: 400, label: '400 tokens', note: '2 runs' },
			{ date: '2026-07-03', value: 1_100, label: '1,100 tokens', note: '5 runs' },
			{ date: '2026-07-04', value: 500, label: '500 tokens', note: '3 runs' },
		]
		const summary = summarizeDailySeries(series)
		expect(summary.total).toBe(2_000)
		expect(summary.average).toBe(500)
		expect(summary.activeDays).toBe(3)
		expect(summary.peak?.date).toBe('2026-07-03')
	})

	it('exports RFC-4180 CSV with quoted labels containing commas or quotes', () => {
		const csv = dailySeriesToCsv(
			[{ date: '2026-07-03', value: 1_100, label: '1,100 "tokens"', note: '5 runs' }],
			'Tokens',
		)
		expect(csv).toBe('date,tokens,label,note\n2026-07-03,1100,"1,100 ""tokens""",5 runs')
	})
})

describe('computeDailyCapProgress', () => {
	it('returns null without a positive daily cap and classifies normal, warning, and critical tones', () => {
		expect(computeDailyCapProgress(100_000, null)).toBeNull()
		expect(computeDailyCapProgress(100_000, 0)).toBeNull()

		expect(computeDailyCapProgress(500_000, 1_000_000)).toEqual({
			percent: 50,
			clampedPercent: 50,
			remainingMicroUsd: 500_000,
			tone: 'normal',
		})
		expect(computeDailyCapProgress(800_000, 1_000_000)).toEqual({
			percent: 80,
			clampedPercent: 80,
			remainingMicroUsd: 200_000,
			tone: 'warning',
		})
		expect(computeDailyCapProgress(1_250_000, 1_000_000)).toEqual({
			percent: 125,
			clampedPercent: 100,
			remainingMicroUsd: 0,
			tone: 'critical',
		})
	})
})

describe('formatCompactUsdTick', () => {
	it('formats micro-USD values as compact axis ticks', () => {
		expect(formatCompactUsdTick(0)).toBe('$0')
		expect(formatCompactUsdTick(50)).toBe('<$0.0001')
		expect(formatCompactUsdTick(2_500)).toBe('$0.0025')
		expect(formatCompactUsdTick(50_000)).toBe('$0.05')
		expect(formatCompactUsdTick(12_340_000)).toBe('$12.34')
		expect(formatCompactUsdTick(5_000_000)).toBe('$5')
		expect(formatCompactUsdTick(1_250_000_000)).toBe('$1.25K')
	})
})

describe('rankAgentSpendToday', () => {
	it('sorts agents descending by spend with alphabetical tie-break and computes share percentages', () => {
		const ranked = rankAgentSpendToday(
			[
				{ agentId: 'a1', agentName: 'Zeta', spendMicroUsd: 250_000 },
				{ agentId: 'a2', agentName: 'Alpha', spendMicroUsd: 250_000 },
				{ agentId: 'a3', agentName: 'Scout', spendMicroUsd: 500_000 },
			],
			1_000_000,
		)
		expect(ranked).toEqual([
			{ agentId: 'a3', agentName: 'Scout', spendMicroUsd: 500_000, sharePercent: 50 },
			{ agentId: 'a2', agentName: 'Alpha', spendMicroUsd: 250_000, sharePercent: 25 },
			{ agentId: 'a1', agentName: 'Zeta', spendMicroUsd: 250_000, sharePercent: 25 },
		])
	})
})
