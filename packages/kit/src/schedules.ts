/**
 * Cron expressions for scheduled tasks. A schedule is five fields
 * (`minute hour day-of-month month day-of-week`) evaluated in the schedule's
 * IANA timezone, so a daily 08:00 task fires at 08:00 local time even across
 * DST transitions. The Agents SDK `schedule()` takes a UTC instant, so the
 * DO re-arms each schedule from the next local occurrence computed here.
 */
import { isTimeZone } from './spend'

export const SCHEDULE_MIN_INTERVAL_MINUTES = 5

/** Field bounds: [min, max] for minute, hour, day-of-month, month, day-of-week (0 = Sunday). */
const FIELD_BOUNDS: ReadonlyArray<readonly [number, number]> = [
	[0, 59],
	[0, 23],
	[1, 31],
	[1, 12],
	[0, 7],
]

function parseField(field: string, min: number, max: number): Set<number> | null {
	const values = new Set<number>()
	for (const part of field.split(',')) {
		if (!part) return null
		const slashParts = part.split('/')
		if (slashParts.length > 2) return null
		const [range, stepText] = slashParts
		if (stepText !== undefined && !/^\d+$/.test(stepText)) return null
		const step = stepText === undefined ? 1 : Number(stepText)
		if (!Number.isInteger(step) || step < 1) return null
		let start = min
		let end = max
		if (range !== '*') {
			const dashParts = range.split('-')
			if (dashParts.length > 2) return null
			const [a, b] = dashParts
			if (!a || !/^\d+$/.test(a)) return null
			const lo = Number(a)
			if (!Number.isInteger(lo) || lo < min || lo > max) return null
			if (b === undefined) {
				if (stepText === undefined) {
					start = end = lo
				} else {
					start = lo
					end = max
				}
			} else {
				if (!/^\d+$/.test(b)) return null
				const hi = Number(b)
				if (!Number.isInteger(hi) || hi < min || hi > max || hi < lo) return null
				start = lo
				end = hi
			}
		}
		for (let v = start; v <= end; v += step)
			values.add(v % 7 === 0 && min === 0 && max === 7 ? 0 : v)
	}
	return values.size > 0 ? values : null
}

/** Parses a 5-field cron expression into per-field value sets, or null when invalid. */
export function parseCronExpression(cron: string): Set<number>[] | null {
	const fields = cron.trim().split(/\s+/)
	if (fields.length !== 5) return null
	const parsed: Set<number>[] = []
	for (let i = 0; i < 5; i++) {
		const [min, max] = FIELD_BOUNDS[i]!
		const values = parseField(fields[i]!, min, max)
		if (!values) return null
		// Day-of-week 7 is Sunday, same as 0.
		if (i === 4 && values.has(7)) {
			values.delete(7)
			values.add(0)
		}
		parsed.push(values)
	}
	return parsed
}

export function isValidCron(cron: string): boolean {
	return parseCronExpression(cron) !== null
}

/** Smallest gap in minutes between fires of the minute field, or null when unparsable. */
export function minCronGap(cron: string): number | null {
	const parsed = parseCronExpression(cron)
	if (!parsed) return null
	const minutes = [...parsed[0]!].sort((a, b) => a - b)
	if (minutes.length === 1) return 60
	let smallest = 60
	for (let i = 1; i < minutes.length; i++)
		smallest = Math.min(smallest, minutes[i]! - minutes[i - 1]!)
	return Math.min(smallest, 60 - minutes[minutes.length - 1]! + minutes[0]!)
}

const WEEKDAY_INDEX: Record<string, number> = {
	Sun: 0,
	Mon: 1,
	Tue: 2,
	Wed: 3,
	Thu: 4,
	Fri: 5,
	Sat: 6,
}

/** Possible DST fall-back shifts in ms (30m Lord Howe, 60m standard, 120m historical). */
const REPEAT_OFFSETS_MS = [30 * 60_000, 60 * 60_000, 120 * 60_000]

function makeLocalFormatter(timeZone: string) {
	return new Intl.DateTimeFormat('en-US', {
		timeZone,
		hourCycle: 'h23',
		year: 'numeric',
		month: 'numeric',
		day: 'numeric',
		hour: 'numeric',
		minute: 'numeric',
		second: 'numeric',
		weekday: 'short',
	})
}

/** Local wall-clock parts of `at` using a hoisted formatter (no hardcoded offsets). */
function localParts(at: number, fmt: Intl.DateTimeFormat) {
	let year = 0
	let month = 0
	let day = 0
	let hour = 0
	let minute = 0
	let second = 0
	let weekday = 0
	for (const p of fmt.formatToParts(at)) {
		switch (p.type) {
			case 'year':
				year = Number(p.value)
				break
			case 'month':
				month = Number(p.value)
				break
			case 'day':
				day = Number(p.value)
				break
			case 'hour':
				hour = Number(p.value)
				break
			case 'minute':
				minute = Number(p.value)
				break
			case 'second':
				second = Number(p.value)
				break
			case 'weekday':
				weekday = WEEKDAY_INDEX[p.value] ?? 0
				break
		}
	}
	return { year, month, day, hour, minute, second, weekday }
}

type LocalParts = ReturnType<typeof localParts>

function dayMatches(fields: Set<number>[], parts: LocalParts): boolean {
	const domMatch = fields[2].has(parts.day)
	const dowMatch = fields[4].has(parts.weekday)
	// Standard cron: when both day fields are restricted, either may match.
	const domRestricted = fields[2].size !== 31
	const dowRestricted = fields[4].size !== 7
	if (domRestricted && dowRestricted) return domMatch || dowMatch
	return domMatch && dowMatch
}

/** True when `at` is a repeated wall-clock minute during a DST fall-back transition. */
function isRepeatedLocalMinute(at: number, parts: LocalParts, fmt: Intl.DateTimeFormat): boolean {
	for (const delta of REPEAT_OFFSETS_MS) {
		const prev = localParts(at - delta, fmt)
		if (
			prev.year === parts.year &&
			prev.month === parts.month &&
			prev.day === parts.day &&
			prev.hour === parts.hour &&
			prev.minute === parts.minute
		) {
			return true
		}
	}
	return false
}

/**
 * The next instant strictly after `fromMs` matching `cron` in `timeZone`.
 * Evaluates against the local wall clock via a single hoisted Intl formatter,
 * skipping non-matching days/hours so sparse or impossible crons stay fast.
 * DST spring-forward gaps never fire and fall-back repeats fire once (the first
 * occurrence). Returns null for an invalid cron or timezone, or when no
 * occurrence exists within 62 days (e.g. February 30).
 */
export function nextCronRun(cron: string, timeZone: string, fromMs: number): number | null {
	if (!isTimeZone(timeZone)) return null
	const fields = parseCronExpression(cron)
	if (!fields) return null
	const fmt = makeLocalFormatter(timeZone)
	let candidate = Math.floor(fromMs / 60_000) * 60_000 + 60_000
	const limit = candidate + 62 * 24 * 60 * 60_000
	while (candidate <= limit) {
		const parts = localParts(candidate, fmt)
		if (!fields[3].has(parts.month) || !dayMatches(fields, parts)) {
			// Leave a 2-hour margin before local midnight so a DST spring-forward never jumps into day+1.
			const stepMinutes =
				parts.hour < 22 ? (22 - parts.hour) * 60 - parts.minute : 60 - parts.minute
			candidate += stepMinutes * 60_000
			continue
		}
		if (!fields[1].has(parts.hour)) {
			candidate += (60 - parts.minute) * 60_000
			continue
		}
		if (
			parts.second === 0 &&
			fields[0].has(parts.minute) &&
			!isRepeatedLocalMinute(candidate, parts, fmt)
		) {
			return candidate
		}
		candidate += 60_000
	}
	return null
}

/** Whether a cron expression is valid and its minimum gap is at least `minMinutes`. */
export function checkScheduleCron(
	cron: string,
	minMinutes: number = SCHEDULE_MIN_INTERVAL_MINUTES,
): string | null {
	const gap = minCronGap(cron)
	if (gap === null)
		return 'Not a valid five-field cron expression (minute hour day-of-month month day-of-week).'
	if (gap < minMinutes) return `Scheduled tasks must run at least every ${minMinutes} minutes.`
	return null
}
