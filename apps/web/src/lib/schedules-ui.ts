// Pure helpers for agent scheduled tasks: workflow delta, presets, client validation/preview,
// health summaries, and filtering.
import {
	checkScheduleMinInterval,
	hasInlineTimezone,
	isIntervalScheduleExpression,
	SCHEDULE_MIN_INTERVAL_MINUTES,
} from '@hare/kit/browser'

export type ScheduleStatusFilter = 'all' | 'active' | 'paused' | 'error'

export interface SchedulePreset {
	label: string
	expression: string
}

export interface ScheduleSummary {
	total: number
	active: number
	paused: number
	failing: number
}

export interface SchedulePreview {
	error: string | null
	preview: string | null
	usesInlineTimezone: boolean
}

export interface FilterableSchedule {
	name: string
	prompt: string
	schedule: string
	timezone?: string | null
	enabled: boolean
	workflow?: string | null
	lastError?: string | null
}

/** The `workflow` part of a create or update call: nothing unless the choice differs from the saved task. */
export function workflowChange(options: { chosen: string | null; saved?: string | null }) {
	const { chosen, saved = null } = options
	return chosen === saved ? {} : { workflow: chosen }
}

/** Builds one-click schedule presets respecting the agent's minimum interval policy. */
export function buildSchedulePresets(
	minIntervalMinutes: number = SCHEDULE_MIN_INTERVAL_MINUTES,
): SchedulePreset[] {
	const min = Math.max(1, Math.trunc(minIntervalMinutes) || SCHEDULE_MIN_INTERVAL_MINUTES)
	const presets: SchedulePreset[] = []
	if (min <= 15) {
		presets.push({ label: 'Every 15m', expression: 'every 15 minutes' })
	} else if (min < 60) {
		presets.push({ label: `Every ${min}m`, expression: `every ${min} minutes` })
	}
	presets.push(
		{ label: 'Hourly', expression: 'every 1 hour' },
		{ label: 'Daily 09:00', expression: 'every day at 09:00' },
		{ label: 'Weekdays 09:00', expression: 'every weekday at 09:00' },
		{ label: 'Mon & Thu 18:30', expression: 'every week on mon,thu at 18:30' },
	)
	return presets
}

const WALL_CLOCK_DAY_RE = /^every\s+(day|weekday)\s+at\s+(\d{1,2}:\d{2})(?:\s+in\s+\S+)?$/i
const WALL_CLOCK_WEEK_RE = /^every\s+week\s+on\s+([a-z,]+)\s+at\s+(\d{1,2}:\d{2})(?:\s+in\s+\S+)?$/i
const INTERVAL_DETAIL_RE = /^every\s+([1-9]\d*)\s+(minute|minutes|hour|hours)$/i

function isValidClockTime(hhmm: string): boolean {
	const [hStr, mStr] = hhmm.split(':')
	const h = Number(hStr)
	const m = Number(mStr)
	return Number.isInteger(h) && Number.isInteger(m) && h >= 0 && h <= 23 && m >= 0 && m <= 59
}

/** Validates a schedule expression against min-interval policy and builds a human preview. */
export function validateAndPreviewSchedule(options: {
	expression: string
	minIntervalMinutes: number
	timezone?: string
}): SchedulePreview {
	const expr = options.expression.trim()
	if (!expr) return { error: null, preview: null, usesInlineTimezone: false }

	const minError = checkScheduleMinInterval(expr, options.minIntervalMinutes)
	if (minError) {
		return { error: minError, preview: null, usesInlineTimezone: false }
	}

	const inlineTz = hasInlineTimezone(expr)
	const tzSuffix = inlineTz
		? ' (timezone inline)'
		: options.timezone?.trim()
			? ` (${options.timezone.trim()})`
			: ''

	if (isIntervalScheduleExpression(expr)) {
		const match = INTERVAL_DETAIL_RE.exec(expr)
		if (match) {
			const count = Number(match[1])
			const isHour = (match[2] ?? '').toLowerCase().startsWith('hour')
			const unit = isHour ? (count === 1 ? 'hour' : 'hours') : count === 1 ? 'minute' : 'minutes'
			return {
				error: null,
				preview: `Repeats every ${count} ${unit}`,
				usesInlineTimezone: false,
			}
		}
	}

	const dayMatch = WALL_CLOCK_DAY_RE.exec(expr)
	if (dayMatch) {
		const kind = (dayMatch[1] ?? '').toLowerCase()
		const time = dayMatch[2] ?? ''
		if (!isValidClockTime(time)) {
			return {
				error: `Invalid time "${time}". Use 24-hour HH:MM (00:00–23:59).`,
				preview: null,
				usesInlineTimezone: inlineTz,
			}
		}
		return {
			error: null,
			preview:
				kind === 'weekday'
					? `Runs Mon–Fri at ${time}${tzSuffix}`
					: `Runs every day at ${time}${tzSuffix}`,
			usesInlineTimezone: inlineTz,
		}
	}

	const weekMatch = WALL_CLOCK_WEEK_RE.exec(expr)
	if (weekMatch) {
		const days = (weekMatch[1] ?? '')
			.split(',')
			.map((d) => d.trim())
			.filter(Boolean)
			.map((d) => d.charAt(0).toUpperCase() + d.slice(1).toLowerCase())
		const time = weekMatch[2] ?? ''
		if (!isValidClockTime(time)) {
			return {
				error: `Invalid time "${time}". Use 24-hour HH:MM (00:00–23:59).`,
				preview: null,
				usesInlineTimezone: inlineTz,
			}
		}
		return {
			error: null,
			preview: `Runs weekly on ${days.join(', ')} at ${time}${tzSuffix}`,
			usesInlineTimezone: inlineTz,
		}
	}

	return { error: null, preview: null, usesInlineTimezone: inlineTz }
}

/** Single-pass summary counts for scheduled tasks. */
export function summarizeSchedules(schedules: readonly FilterableSchedule[]): ScheduleSummary {
	let active = 0
	let paused = 0
	let failing = 0
	for (const item of schedules) {
		if (item.enabled) active += 1
		else paused += 1
		if (item.lastError) failing += 1
	}
	return { total: schedules.length, active, paused, failing }
}

/** Filters scheduled tasks by status/error pill and free-text query. */
export function filterSchedules<T extends FilterableSchedule>(
	schedules: readonly T[],
	options: { search: string; status: ScheduleStatusFilter },
): T[] {
	const q = options.search.trim().toLowerCase()
	return schedules.filter((item) => {
		if (options.status === 'active' && !item.enabled) return false
		if (options.status === 'paused' && item.enabled) return false
		if (options.status === 'error' && !item.lastError) return false
		if (!q) return true
		return (
			item.name.toLowerCase().includes(q) ||
			item.prompt.toLowerCase().includes(q) ||
			item.schedule.toLowerCase().includes(q) ||
			(item.timezone?.toLowerCase().includes(q) ?? false) ||
			(item.workflow?.toLowerCase().includes(q) ?? false) ||
			(item.lastError?.toLowerCase().includes(q) ?? false)
		)
	})
}

/** Builds a non-colliding copy name when duplicating a scheduled task. */
export function duplicatedScheduleName(sourceName: string): string {
	const base = sourceName.trim()
	return base.endsWith('(copy)') ? `${base} 2` : `${base} (copy)`
}
