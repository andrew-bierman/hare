import { describe, expect, it } from 'vitest'
import { checkScheduleCron, minCronGap, nextCronRun, parseCronExpression } from '../src/schedules'

const NY = 'America/New_York'

describe('parseCronExpression', () => {
	it('accepts five fields and expands ranges, steps and lists', () => {
		const parsed = parseCronExpression('*/15 9-17 * * 1-5')
		expect(parsed).not.toBeNull()
		expect([...(parsed?.[0] ?? [])].sort((a, b) => a - b)).toEqual([0, 15, 30, 45])
		expect([...(parsed?.[1] ?? [])].sort((a, b) => a - b)).toEqual([
			9, 10, 11, 12, 13, 14, 15, 16, 17,
		])
		expect([...(parsed?.[4] ?? [])].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5])
	})
	it('rejects wrong field counts and out-of-range values', () => {
		expect(parseCronExpression('0 9 * *')).toBeNull()
		expect(parseCronExpression('60 * * * *')).toBeNull()
		expect(parseCronExpression('0 24 * * *')).toBeNull()
		expect(parseCronExpression('0 0 32 * *')).toBeNull()
		expect(parseCronExpression('0 0 * 13 *')).toBeNull()
		expect(parseCronExpression('0 0 * * 8')).toBeNull()
		expect(parseCronExpression('x * * * *')).toBeNull()
		expect(parseCronExpression('0 9 * * ,1')).toBeNull()
		expect(parseCronExpression('1- * * * *')).toBeNull()
		expect(parseCronExpression('-1 * * * *')).toBeNull()
		expect(parseCronExpression('*/0 * * * *')).toBeNull()
		expect(parseCronExpression('1/2/3 * * * *')).toBeNull()
	})
	it('treats 7 as Sunday', () => {
		expect([...(parseCronExpression('0 0 * * 7')?.[4] ?? [])]).toEqual([0])
	})
})

describe('minCronGap / checkScheduleCron', () => {
	it('computes the smallest minute gap including wrap-around', () => {
		expect(minCronGap('0 9 * * *')).toBe(60)
		expect(minCronGap('*/10 * * * *')).toBe(10)
		expect(minCronGap('0,50 * * * *')).toBe(10)
		expect(minCronGap('bad')).toBeNull()
	})
	it('enforces the five-minute minimum interval', () => {
		expect(checkScheduleCron('0 9 * * *')).toBeNull()
		expect(checkScheduleCron('*/4 * * * *')).toMatch(/at least every 5 minutes/)
		expect(checkScheduleCron('not-a-cron')).toMatch(/five-field/)
	})
})

describe('nextCronRun', () => {
	it('returns the next UTC occurrence strictly after fromMs', () => {
		const from = Date.UTC(2026, 0, 15, 8, 0, 0)
		expect(nextCronRun('0 9 * * *', 'UTC', from)).toBe(Date.UTC(2026, 0, 15, 9, 0, 0))
		expect(nextCronRun('0 9 * * *', 'UTC', Date.UTC(2026, 0, 15, 9, 0, 0))).toBe(
			Date.UTC(2026, 0, 16, 9, 0, 0),
		)
	})
	it('fires at the local wall-clock time in a named timezone', () => {
		// 09:00 in New York in January is 14:00 UTC.
		expect(nextCronRun('0 9 * * *', NY, Date.UTC(2026, 0, 15, 0, 0, 0))).toBe(
			Date.UTC(2026, 0, 15, 14, 0, 0),
		)
	})
	it('shifts across the spring-forward DST gap (no 02:30 local time)', () => {
		// 2026-03-08 02:30 does not exist in New York; next occurrence is 2026-03-09 02:30 EDT (06:30 UTC).
		expect(nextCronRun('30 2 * * *', NY, Date.UTC(2026, 2, 7, 12, 0, 0))).toBe(
			Date.UTC(2026, 2, 9, 6, 30, 0),
		)
	})
	it('fires once on the fall-back repeated hour', () => {
		// 2026-11-01 01:30 occurs twice in New York; the first (EDT, 05:30 UTC) wins.
		expect(nextCronRun('30 1 * * *', NY, Date.UTC(2026, 10, 1, 0, 0, 0))).toBe(
			Date.UTC(2026, 10, 1, 5, 30, 0),
		)
	})
	it('honours day-of-week and day-of-month restrictions', () => {
		// Mondays only: 2026-01-15 is a Thursday, next Monday is 2026-01-19.
		expect(nextCronRun('0 9 * * 1', 'UTC', Date.UTC(2026, 0, 15, 0, 0, 0))).toBe(
			Date.UTC(2026, 0, 19, 9, 0, 0),
		)
		expect(nextCronRun('0 9 1 * *', 'UTC', Date.UTC(2026, 0, 15, 0, 0, 0))).toBe(
			Date.UTC(2026, 1, 1, 9, 0, 0),
		)
	})
	it('returns null for invalid cron or timezone, and for impossible dates', () => {
		expect(nextCronRun('bad', 'UTC', 0)).toBeNull()
		expect(nextCronRun('0 9 * * *', 'Not/AZone', 0)).toBeNull()
		expect(nextCronRun('0 0 30 2 *', 'UTC', Date.UTC(2026, 0, 1))).toBeNull()
	})
})
