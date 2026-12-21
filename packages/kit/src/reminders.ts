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
 * Smallest gap in minutes between fires of a 5-field cron expression's minute
 * field (including wrap-around from 59 to 0). Returns `null` if the expression
 * does not have 5 fields (the scheduler validates syntax).
 */
export function minCronMinuteGap(cron: string): number | null {
	const fields = cron.trim().split(/\s+/)
	if (fields.length !== 5) return null
	const minutes = expandMinutes(fields[0]!)
	if (!minutes || minutes.length === 0) return null
	if (minutes.length === 1) return 60
	let smallest = 60
	for (let i = 1; i < minutes.length; i++) {
		smallest = Math.min(smallest, minutes[i]! - minutes[i - 1]!)
	}
	smallest = Math.min(smallest, 60 - minutes[minutes.length - 1]! + minutes[0]!)
	return smallest
}

function expandMinutes(field: string): number[] | null {
	const set = new Set<number>()
	for (const part of field.split(',')) {
		const [range, stepText] = part.split('/')
		const step = stepText === undefined ? 1 : Number(stepText)
		if (!Number.isInteger(step) || step < 1) return null
		let start = 0
		let end = 59
		if (range !== '*') {
			const [a, b] = range!.split('-')
			start = Number(a)
			end = b === undefined ? (stepText === undefined ? start : 59) : Number(b)
			if (
				!Number.isInteger(start) ||
				!Number.isInteger(end) ||
				start < 0 ||
				end > 59 ||
				start > end
			)
				return null
		}
		for (let m = start; m <= end; m += step) set.add(m)
	}
	return [...set].sort((a, b) => a - b)
}

/** The user-role message submitted when a scheduled reminder fires. Ported from Tern `src/agent/events.ts`. */
export function reminderPrompt(reminder: { description: string; recurring: boolean }): string {
	return `A reminder you scheduled ${reminder.recurring ? '(recurring) ' : ''}is due now: ${reminder.description}\n\nDo what it asks, then end with a short summary.`
}
