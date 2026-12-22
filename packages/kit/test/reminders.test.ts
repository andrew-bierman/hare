import { describe, expect, it } from 'vitest'
import {
	checkReminderLimit,
	minCronMinuteGap,
	REMINDER_MAX_COUNT,
	REMINDER_MIN_INTERVAL_SECONDS,
	reminderPrompt,
} from '../src/reminders'

const NOW = Date.UTC(2026, 0, 1, 12, 0, 0)

describe('reminders', () => {
	it('enforces the per-agent reminder count limit', () => {
		expect(() =>
			checkReminderLimit({
				existingCount: REMINDER_MAX_COUNT - 1,
				when: { type: 'delayed', delayInSeconds: REMINDER_MIN_INTERVAL_SECONDS },
				nowMs: NOW,
			}),
		).not.toThrow()
		expect(() =>
			checkReminderLimit({
				existingCount: REMINDER_MAX_COUNT,
				when: { type: 'delayed', delayInSeconds: REMINDER_MIN_INTERVAL_SECONDS },
				nowMs: NOW,
			}),
		).toThrow(/at most 10/)
	})

	it('enforces the 5-minute minimum interval for delayed and scheduled reminders', () => {
		expect(() =>
			checkReminderLimit({
				existingCount: 0,
				when: { type: 'delayed', delayInSeconds: 299 },
				nowMs: NOW,
			}),
		).toThrow(/5 minutes/)
		expect(() =>
			checkReminderLimit({
				existingCount: 0,
				when: { type: 'delayed', delayInSeconds: 300 },
				nowMs: NOW,
			}),
		).not.toThrow()
		expect(() =>
			checkReminderLimit({
				existingCount: 0,
				when: { type: 'scheduled', date: new Date(NOW + 60_000).toISOString() },
				nowMs: NOW,
			}),
		).toThrow(/5 minutes/)
		expect(() =>
			checkReminderLimit({
				existingCount: 0,
				when: { type: 'scheduled', date: new Date(NOW + 300_000).toISOString() },
				nowMs: NOW,
			}),
		).not.toThrow()
		expect(() =>
			checkReminderLimit({
				existingCount: 0,
				when: { type: 'scheduled', date: 'not-a-date' },
				nowMs: NOW,
			}),
		).toThrow(/Not a date/)
	})

	it('enforces the 5-minute minimum interval for cron expressions', () => {
		expect(minCronMinuteGap('* * * * *')).toBe(1)
		expect(minCronMinuteGap('*/4 * * * *')).toBe(4)
		expect(minCronMinuteGap('*/5 * * * *')).toBe(5)
		expect(minCronMinuteGap('0,57 * * * *')).toBe(3)
		expect(minCronMinuteGap('0,30 * * * *')).toBe(30)
		expect(minCronMinuteGap('0 9 * * *')).toBe(60)
		expect(minCronMinuteGap('0-30/10 * * * *')).toBe(10)
		expect(minCronMinuteGap('@minutely')).toBe(1)
		expect(minCronMinuteGap('@hourly')).toBe(60)
		expect(minCronMinuteGap('*/10 * * * * *')).toBe(0)
		expect(minCronMinuteGap('invalid')).toBeNull()
		expect(() =>
			checkReminderLimit({
				existingCount: 0,
				when: { type: 'cron', cron: '*/2 * * * *' },
				nowMs: NOW,
			}),
		).toThrow(/every 5 minutes/)
		expect(() =>
			checkReminderLimit({
				existingCount: 0,
				when: { type: 'cron', cron: '*/5 * * * *' },
				nowMs: NOW,
			}),
		).not.toThrow()
	})

	it('rejects no-schedule', () => {
		expect(() =>
			checkReminderLimit({
				existingCount: 0,
				when: { type: 'no-schedule' },
				nowMs: NOW,
			}),
		).toThrow(/when/)
	})

	it('formats one-shot and recurring reminder prompts', () => {
		expect(reminderPrompt({ description: 'Check deploys', recurring: false })).toContain(
			'Check deploys',
		)
		expect(reminderPrompt({ description: 'Check deploys', recurring: false })).not.toContain(
			'(recurring)',
		)
		expect(reminderPrompt({ description: 'Check deploys', recurring: true })).toContain(
			'(recurring)',
		)
	})
})
