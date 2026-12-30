import { describe, expect, it } from 'vitest'
import {
	checkReminderLimit,
	localizeLegacyUtcCron,
	minCronMinuteGap,
	nextCronOccurrence,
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

	it('computes next cron occurrences in an IANA timezone across DST changes', () => {
		// America/New_York springs forward on 8 March 2026 (EST -05:00 -> EDT -04:00)
		expect(
			nextCronOccurrence({
				cron: '0 8 * * 1-5',
				timeZone: 'America/New_York',
				after: new Date('2026-03-05T20:00:00Z'),
			}).toISOString(),
		).toBe('2026-03-06T13:00:00.000Z')
		expect(
			nextCronOccurrence({
				cron: '0 8 * * 1-5',
				timeZone: 'America/New_York',
				after: new Date('2026-03-06T20:00:00Z'),
			}).toISOString(),
		).toBe('2026-03-09T12:00:00.000Z')

		// UTC stays at 08:00Z
		expect(
			nextCronOccurrence({
				cron: '0 8 * * 1-5',
				timeZone: 'UTC',
				after: new Date('2026-03-06T20:00:00Z'),
			}).toISOString(),
		).toBe('2026-03-09T08:00:00.000Z')

		// Europe/London falls back on 25 October 2026 (BST +01:00 -> GMT +00:00)
		expect(
			nextCronOccurrence({
				cron: '0 8 * * *',
				timeZone: 'Europe/London',
				after: new Date('2026-10-23T20:00:00Z'),
			}).toISOString(),
		).toBe('2026-10-24T07:00:00.000Z')
		expect(
			nextCronOccurrence({
				cron: '0 8 * * *',
				timeZone: 'Europe/London',
				after: new Date('2026-10-24T20:00:00Z'),
			}).toISOString(),
		).toBe('2026-10-25T08:00:00.000Z')

		// Normalises whitespace
		expect(
			nextCronOccurrence({
				cron: '  0   8 * *  1-5 ',
				timeZone: 'UTC',
				after: new Date('2026-03-05T20:00:00Z'),
			}).toISOString(),
		).toBe('2026-03-06T08:00:00.000Z')

		// Invalid cron throws
		expect(() =>
			nextCronOccurrence({
				cron: 'not a cron',
				timeZone: 'UTC',
				after: new Date('2026-03-05T20:00:00Z'),
			}),
		).toThrow('Not a cron expression: not a cron')
	})

	it('localizes legacy UTC cron reminders to their intended local wall clock', () => {
		expect(
			localizeLegacyUtcCron({
				cron: '0 16 * * 1-5',
				timeZone: 'America/Phoenix',
				after: new Date('2026-01-05T00:00:00Z'),
			}),
		).toEqual({ cron: '0 9 * * 1,2,3,4,5', timeZone: 'America/Phoenix' })

		// An early UTC weekday belongs to the previous local day.
		expect(
			localizeLegacyUtcCron({
				cron: '0 2 * * 1',
				timeZone: 'America/Phoenix',
				after: new Date('2026-01-05T00:00:00Z'),
			}),
		).toEqual({ cron: '0 19 * * 0', timeZone: 'America/Phoenix' })

		// Interval expressions do not anchor a wall clock and only move to the agent zone.
		expect(
			localizeLegacyUtcCron({
				cron: '*/15 * * * *',
				timeZone: 'America/Phoenix',
				after: new Date('2026-01-05T00:00:00Z'),
			}),
		).toEqual({ cron: '*/15 * * * *', timeZone: 'America/Phoenix' })

		// A date-restricted expression that crosses midnight keeps its UTC instant.
		expect(
			localizeLegacyUtcCron({
				cron: '0 2 1 * *',
				timeZone: 'America/Phoenix',
				after: new Date('2026-01-05T00:00:00Z'),
			}),
		).toEqual({ cron: '0 2 1 * *', timeZone: 'UTC' })
	})
})
