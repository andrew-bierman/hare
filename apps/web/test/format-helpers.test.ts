import { describe, expect, it } from 'vitest'
import { formatCapReset, formatMicroUsd, formatTokenPrice } from '../src/lib/format'

describe('web formatting helpers', () => {
	it('formats micro-USD as dollars with more precision below one cent', () => {
		expect(formatMicroUsd(0)).toBe('$0.00')
		expect(formatMicroUsd(270_000)).toBe('$0.27')
		expect(formatMicroUsd(1_234_567)).toBe('$1.23')
		expect(formatMicroUsd(2_500)).toBe('$0.0025')
	})

	it('formats a per-million-token price as input and output', () => {
		expect(formatTokenPrice({ input: 270_000, output: 1_500_000 })).toBe(
			'$0.27 in · $1.50 out / 1M tokens',
		)
		expect(formatTokenPrice({ input: 0, output: 0 })).toBe('$0.00 in · $0.00 out / 1M tokens')
	})

	it('shows the time until the next local midnight for the requested timezone', () => {
		const at = (iso: string) => formatCapReset({ now: Date.parse(iso), timeZone: 'UTC' })
		expect(at('2026-01-01T00:00:00.000Z')).toBe('Resets at midnight UTC (in 24h)')
		expect(at('2026-01-01T12:00:00.000Z')).toBe('Resets at midnight UTC (in 12h)')
		expect(at('2026-01-01T12:01:00.000Z')).toBe('Resets at midnight UTC (in 11h 59m)')
		expect(at('2026-01-01T23:30:00.000Z')).toBe('Resets at midnight UTC (in 30m)')
	})

	it('handles DST timezones without landing on the wrong day', () => {
		// 2026-11-01 is the US fall-back day (25 hours long). At 23:30 local, midnight is 30m away.
		const now = Date.parse('2026-11-02T04:30:00.000Z') // 2026-11-01 23:30 EST
		expect(formatCapReset({ now, timeZone: 'America/New_York' })).toBe(
			'Resets at midnight America/New_York (in 30m)',
		)
	})
})
