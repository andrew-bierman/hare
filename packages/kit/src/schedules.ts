/**
 * Policy helpers for agent scheduled tasks. Syntax parsing, timezone validation,
 * DST transitions, and next-occurrence calculation are handled natively by the
 * Agents SDK Scheduler (`declareSchedules` / `listDeclaredSchedules`).
 */

export const SCHEDULE_MIN_INTERVAL_MINUTES = 5

const INTERVAL_RE = /^every\s+([1-9]\d*)\s+(minute|minutes|hour|hours)$/i
const INLINE_TIMEZONE_RE = /\sin\s+[A-Za-z_][A-Za-z0-9_+\-/]*$/i

/** True when `expression` is a fixed interval (`every N minutes` / `every N hours`). */
export function isIntervalScheduleExpression(expression: string): boolean {
	return INTERVAL_RE.test(expression.trim())
}

/** True when `expression` specifies a timezone inline (`... in Europe/London`). */
export function hasInlineTimezone(expression: string): boolean {
	return INLINE_TIMEZONE_RE.test(expression.trim())
}

/**
 * Enforces Hare's per-agent minimum interval limit for interval expressions.
 * Wall-clock expressions (`every day at ...`, `every weekday at ...`, `every week on ...`)
 * fire at most once per 24 hours, which always satisfies `minMinutes <= 60`.
 */
export function checkScheduleMinInterval(
	expression: string,
	minMinutes: number = SCHEDULE_MIN_INTERVAL_MINUTES,
): string | null {
	const match = INTERVAL_RE.exec(expression.trim())
	if (!match) return null
	const count = Number(match[1])
	const unit = match[2]!.toLowerCase()
	const intervalMinutes = unit.startsWith('hour') ? count * 60 : count
	if (intervalMinutes < minMinutes) {
		return `Scheduled tasks must run at least every ${minMinutes} minutes.`
	}
	return null
}
