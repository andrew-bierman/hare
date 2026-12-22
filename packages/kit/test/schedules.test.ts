import { describe, expect, it } from 'vitest'
import {
	checkScheduleMinInterval,
	hasInlineTimezone,
	isIntervalScheduleExpression,
} from '../src/schedules'

describe('schedule policy helpers', () => {
	it('identifies interval expressions and inline timezones', () => {
		expect(isIntervalScheduleExpression('every 15 minutes')).toBe(true)
		expect(isIntervalScheduleExpression('every 1 hour')).toBe(true)
		expect(isIntervalScheduleExpression('every day at 09:00')).toBe(false)

		expect(hasInlineTimezone('every day at 09:00 in Europe/London')).toBe(true)
		expect(hasInlineTimezone('every day at 09:00')).toBe(false)
	})

	it('enforces minIntervalMinutes on interval expressions without rejecting wall-clock schedules', () => {
		expect(checkScheduleMinInterval('every 4 minutes', 5)).toMatch(/at least every 5 minutes/)
		expect(checkScheduleMinInterval('every 5 minutes', 5)).toBeNull()
		expect(checkScheduleMinInterval('every 1 hour', 60)).toBeNull()
		expect(checkScheduleMinInterval('every 10 minutes', 15)).toMatch(/at least every 15 minutes/)
		expect(checkScheduleMinInterval('every day at 09:00', 60)).toBeNull()
	})
})
