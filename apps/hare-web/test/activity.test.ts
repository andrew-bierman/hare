import { describe, expect, it } from 'vitest'
import {
	formatAgo,
	formatCount,
	formatDuration,
	formatRate,
	isBilled,
	plural,
	successRate,
} from '../src/lib/activity'

describe('activity wording', () => {
	it('shows a duration in the units that matter', () => {
		expect([0, 850, 4_200, 9_960, 59_600, 185_000, 4_320_000].map(formatDuration)).toEqual([
			'0ms',
			'850ms',
			'4.2s',
			'10s',
			'1m 0s',
			'3m 5s',
			'1h 12m',
		])
	})

	it('shows how long ago something was, even when the server clock is ahead', () => {
		const now = 1_000_000_000_000
		const ago = (ms: number) => formatAgo(now - ms, now)
		expect([-5_000, 59_000, 5 * 60_000, 3 * 3_600_000, 50 * 3_600_000].map(ago)).toEqual([
			'just now',
			'just now',
			'5m ago',
			'3h ago',
			'2d ago',
		])
	})

	it('shortens counts and pluralizes', () => {
		expect([940, 12_400, 3_100_000].map(formatCount)).toEqual(['940', '12.4K', '3.1M'])
		expect([plural(0, 'run'), plural(1, 'run'), plural(2, 'run')]).toEqual([
			'0 runs',
			'1 run',
			'2 runs',
		])
	})

	it('never rounds a failure away', () => {
		expect(formatRate(0, 0)).toBeNull()
		expect(formatRate(0, 10)).toBe('0%')
		expect(formatRate(1, 1_000)).toBe('<1%')
		expect(formatRate(999, 1_000)).toBe('>99%')
		expect(formatRate(10, 10)).toBe('100%')
	})

	it('has no success rate when nothing finished on its own', () => {
		expect(successRate({ completed: 0, failed: 0 })).toBeNull()
		expect(successRate({ completed: 3, failed: 1 })).toBe('75%')
	})
})

describe('isBilled', () => {
	const own = {
		mode: 'hosted',
		status: 'active',
		balanceMicroUsd: 0,
		recentSpendMicroUsd: 0,
	} as const

	it('leaves spend out for an org that only runs on its own keys', () => {
		expect(isBilled(own)).toBe(false)
		expect(isBilled({ ...own, mode: 'self', balanceMicroUsd: 5 })).toBe(false)
	})

	it('keeps it for credit, recent spend or a suspension', () => {
		expect(isBilled({ ...own, balanceMicroUsd: 1 })).toBe(true)
		expect(isBilled({ ...own, mode: 'self', recentSpendMicroUsd: 1 })).toBe(true)
		expect(isBilled({ ...own, status: 'suspended' })).toBe(true)
	})
})
