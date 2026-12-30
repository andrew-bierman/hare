import { parseCronExpression } from 'cron-schedule'

/**
 * Reminder limits and prompt formatting for hosted agents (plan §5).
 * Reminders are capped at 10 per agent instance with a 5-minute minimum
 * interval so a model cannot spam turns or drain an org's balance.
 */

export const REMINDER_MAX_COUNT = 10
export const REMINDER_MIN_INTERVAL_SECONDS = 300
const REMINDER_MIN_INTERVAL_MINUTES = REMINDER_MIN_INTERVAL_SECONDS / 60

export type ReminderWhen =
	| { type: 'scheduled'; date: string }
	| { type: 'delayed'; delayInSeconds: number }
	| { type: 'cron'; cron: string }
	| { type: 'no-schedule' }

/**
 * Throws when adding a reminder would exceed the per-agent count limit or fire
 * sooner/more frequently than `REMINDER_MIN_INTERVAL_SECONDS`.
 */
export function checkReminderLimit(options: {
	existingCount: number
	when: ReminderWhen
	nowMs?: number
}): void {
	const { existingCount, when, nowMs = Date.now() } = options
	if (existingCount >= REMINDER_MAX_COUNT) {
		throw new Error(`Reminder limit reached: at most ${REMINDER_MAX_COUNT} reminders per agent`)
	}
	if (when.type === 'delayed') {
		if (when.delayInSeconds < REMINDER_MIN_INTERVAL_SECONDS) {
			throw new Error(
				`Reminders must be at least ${REMINDER_MIN_INTERVAL_MINUTES} minutes apart (${REMINDER_MIN_INTERVAL_SECONDS}s)`,
			)
		}
		return
	}
	if (when.type === 'scheduled') {
		const at = new Date(when.date)
		if (Number.isNaN(at.getTime())) throw new Error(`Not a date: ${when.date}`)
		if (at.getTime() - nowMs < REMINDER_MIN_INTERVAL_SECONDS * 1000) {
			throw new Error(
				`Reminders must be scheduled at least ${REMINDER_MIN_INTERVAL_MINUTES} minutes from now`,
			)
		}
		return
	}
	if (when.type === 'cron') {
		const gap = minCronMinuteGap(when.cron)
		if (gap !== null && gap < REMINDER_MIN_INTERVAL_MINUTES) {
			throw new Error(
				`Recurring reminders must run at least every ${REMINDER_MIN_INTERVAL_MINUTES} minutes`,
			)
		}
		return
	}
	throw new Error('Say when the reminder should come due')
}

/**
 * Smallest gap in minutes between fires of a cron expression's minute field
 * (including wrap-around from 59 to 0). Returns `null` if the expression cannot
 * be parsed (the scheduler validates syntax).
 */
export function minCronMinuteGap(cron: string): number | null {
	let parsed: ReturnType<typeof parseCronExpression>
	try {
		parsed = parseCronExpression(cron.trim().replace(/\s+/g, ' '))
	} catch {
		return null
	}
	if (parsed.seconds.length > 1) return 0
	const { minutes } = parsed
	if (minutes.length === 1) return 60
	let smallest = 60
	for (let i = 1; i < minutes.length; i++) {
		smallest = Math.min(smallest, minutes[i]! - minutes[i - 1]!)
	}
	smallest = Math.min(smallest, 60 - minutes[minutes.length - 1]! + minutes[0]!)
	return smallest
}

/** The user-role message submitted when a scheduled reminder fires. Ported from Tern `src/agent/events.ts`. */
export function reminderPrompt(reminder: { description: string; recurring: boolean }): string {
	return `A reminder you scheduled ${reminder.recurring ? '(recurring) ' : ''}is due now: ${reminder.description}\n\nDo what it asks, then end with a short summary.`
}

const zoneFormatters = new Map<string, Intl.DateTimeFormat>()

interface WallClockFields {
	year: number
	month: number
	day: number
	hour: number
	minute: number
	second: number
}

function zoneFormatter(timeZone: string): Intl.DateTimeFormat {
	let fmt = zoneFormatters.get(timeZone)
	if (!fmt) {
		fmt = new Intl.DateTimeFormat('en-US', {
			timeZone,
			hourCycle: 'h23',
			year: 'numeric',
			month: 'numeric',
			day: 'numeric',
			hour: 'numeric',
			minute: 'numeric',
			second: 'numeric',
		})
		zoneFormatters.set(timeZone, fmt)
	}
	return fmt
}

function wallClockFields(date: Date, timeZone: string): WallClockFields {
	const parts = zoneFormatter(timeZone).formatToParts(date)
	const read = (type: Intl.DateTimeFormatPartTypes) => {
		const part = parts.find((p) => p.type === type)
		return part ? Number(part.value) : 0
	}
	return {
		year: read('year'),
		month: read('month'),
		day: read('day'),
		hour: read('hour'),
		minute: read('minute'),
		second: read('second'),
	}
}

function zoneOffsetMs(instantMs: number, timeZone: string): number {
	const f = wallClockFields(new Date(instantMs), timeZone)
	// Truncate sub-second precision so it matches formatToParts output.
	return (
		Date.UTC(f.year, f.month - 1, f.day, f.hour, f.minute, f.second) -
		Math.floor(instantMs / 1000) * 1000
	)
}

function wallClockToUtcMs(fields: WallClockFields, timeZone: string): number {
	const guess = Date.UTC(
		fields.year,
		fields.month - 1,
		fields.day,
		fields.hour,
		fields.minute,
		fields.second,
	)
	const firstOffset = zoneOffsetMs(guess, timeZone)
	const first = guess - firstOffset
	const secondOffset = zoneOffsetMs(first, timeZone)
	return secondOffset === firstOffset ? first : guess - secondOffset
}

/**
 * Returns the next occurrence of `cron` evaluated in the IANA `timeZone`
 * strictly after `after` (defaulting to now).
 */
export function nextCronOccurrence(options: {
	cron: string
	timeZone: string
	after?: Date
}): Date {
	let parsed: ReturnType<typeof parseCronExpression>
	try {
		parsed = parseCronExpression(options.cron.trim().replace(/\s+/g, ' '))
	} catch {
		throw new Error(`Not a cron expression: ${options.cron}`)
	}
	const after = options.after ?? new Date()
	const afterMs = after.getTime()
	const start = wallClockFields(after, options.timeZone)
	// cron-schedule reads local fields, so we feed it wall-clock fields as a local Date.
	let cursor = new Date(
		start.year,
		start.month - 1,
		start.day,
		start.hour,
		start.minute,
		start.second,
	)
	for (let attempt = 0; attempt < 5; attempt++) {
		const nextFake = parsed.getNextDate(cursor)
		const candidate = wallClockToUtcMs(
			{
				year: nextFake.getFullYear(),
				month: nextFake.getMonth() + 1,
				day: nextFake.getDate(),
				hour: nextFake.getHours(),
				minute: nextFake.getMinutes(),
				second: nextFake.getSeconds(),
			},
			options.timeZone,
		)
		if (candidate > afterMs) return new Date(candidate)
		cursor = nextFake
	}
	throw new Error(`Could not compute next occurrence for cron expression: ${options.cron}`)
}

/**
 * Rewrites a legacy reminder's cron from UTC to the agent's timezone. For a fixed time of day it
 * keeps the legacy next fire instant, expressed as the local wall clock (and weekday if midnight
 * shifts it) so later daylight-saving changes follow the agent's zone. Interval-like expressions
 * have no wall-clock anchor and stay as they are. A monthly/date-restricted expression whose day
 * would roll over cannot be expressed as a local cron, so it keeps its UTC instant.
 */
export function localizeLegacyUtcCron(options: { cron: string; timeZone: string; after?: Date }): {
	cron: string
	timeZone: string
} {
	const cron = options.cron.trim().replace(/\s+/g, ' ')
	if (options.timeZone === 'UTC') return { cron, timeZone: 'UTC' }
	const fields = cron.split(' ')
	if (fields.length !== 5) return { cron, timeZone: options.timeZone }
	let parsed: ReturnType<typeof parseCronExpression>
	try {
		parsed = parseCronExpression(cron)
	} catch {
		return { cron, timeZone: options.timeZone }
	}
	// Wildcards and steps are cadences rather than a time of day; they read the same in any zone.
	if (parsed.minutes.length !== 1 || parsed.hours.length !== 1) {
		return { cron, timeZone: options.timeZone }
	}
	const [, , dayField, monthField, weekdayField] = fields as [
		string,
		string,
		string,
		string,
		string,
	]
	const after = options.after ?? new Date()
	const utcNext = nextCronOccurrence({ cron, timeZone: 'UTC', after })
	const local = wallClockFields(utcNext, options.timeZone)
	const utc = wallClockFields(utcNext, 'UTC')
	const deltaDays = Math.round(
		(Date.UTC(local.year, local.month - 1, local.day) -
			Date.UTC(utc.year, utc.month - 1, utc.day)) /
			86_400_000,
	)
	if (deltaDays !== 0 && (dayField !== '*' || monthField !== '*')) {
		return { cron, timeZone: 'UTC' }
	}
	const weekday =
		weekdayField === '*'
			? '*'
			: [...new Set(parsed.weekdays.map((day) => ((day === 7 ? 0 : day) + deltaDays + 7) % 7))]
					.sort((a, b) => a - b)
					.join(',')
	return {
		cron: `${local.minute} ${local.hour} ${dayField} ${monthField} ${weekday}`,
		timeZone: options.timeZone,
	}
}
