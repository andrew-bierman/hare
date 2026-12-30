// Pure helpers for IANA timezone search, UTC offset / local clock formatting, and browser detection.

export const COMMON_TIMEZONES = [
	'UTC',
	'America/New_York',
	'America/Chicago',
	'America/Denver',
	'America/Los_Angeles',
	'Europe/London',
	'Europe/Paris',
	'Europe/Berlin',
	'Asia/Tokyo',
	'Asia/Singapore',
	'Australia/Sydney',
] as const

export interface TimeZoneEntry {
	tz: string
	lower: string
	offset: string
	offsetLower: string
}

const offsetFormatterCache = new Map<string, Intl.DateTimeFormat>()
const clockFormatterCache = new Map<string, Intl.DateTimeFormat>()

/** Formats a concise UTC offset label like `UTC`, `UTC-7`, or `UTC+5:30` for an IANA timezone. */
export function formatTimeZoneOffset(timeZone: string, now: Date = new Date()): string {
	if (timeZone === 'UTC' || timeZone === 'Etc/UTC') return 'UTC'
	try {
		let fmt = offsetFormatterCache.get(timeZone)
		if (!fmt) {
			fmt = new Intl.DateTimeFormat('en-US', {
				timeZone,
				timeZoneName: 'shortOffset',
			})
			if (offsetFormatterCache.size < 512) offsetFormatterCache.set(timeZone, fmt)
		}
		const part = fmt.formatToParts(now).find((p) => p.type === 'timeZoneName')?.value ?? ''
		if (!part || part === 'GMT' || part === 'UTC') return 'UTC'
		return part.replace(/^GMT/, 'UTC')
	} catch {
		return ''
	}
}

/** Formats the 24-hour local clock (`HH:MM`) for an IANA timezone. */
export function formatTimeZoneLocalClock(timeZone: string, now: Date = new Date()): string {
	try {
		let fmt = clockFormatterCache.get(timeZone)
		if (!fmt) {
			fmt = new Intl.DateTimeFormat('en-GB', {
				timeZone,
				hour: '2-digit',
				minute: '2-digit',
				hourCycle: 'h23',
			})
			if (clockFormatterCache.size < 512) clockFormatterCache.set(timeZone, fmt)
		}
		return fmt.format(now)
	} catch {
		return ''
	}
}

/** Detects the host browser's IANA timezone when supported by the picker list. */
export function detectBrowserTimeZone(supported: ReadonlySet<string>): string | null {
	try {
		const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone
		if (!resolved) return null
		if (supported.has(resolved)) return resolved
		if (resolved === 'Etc/UTC' && supported.has('UTC')) return 'UTC'
		return null
	} catch {
		return null
	}
}

/** Builds searchable timezone index entries with precomputed lowercase names and UTC offsets. */
export function buildTimeZoneEntries(
	zones: readonly string[],
	now: Date = new Date(),
): TimeZoneEntry[] {
	return zones.map((tz) => {
		const offset = formatTimeZoneOffset(tz, now)
		return {
			tz,
			lower: tz.toLowerCase(),
			offset,
			offsetLower: offset.toLowerCase(),
		}
	})
}

/** Filters timezones by IANA identifier or UTC offset, placing prefix matches first. */
export function filterTimeZoneEntries(
	entries: readonly TimeZoneEntry[],
	options: { query: string; currentValue: string; maxVisible: number },
): { visible: TimeZoneEntry[]; totalMatched: number } {
	const q = options.query.trim().toLowerCase()
	if (!q) {
		const head = entries.slice(0, options.maxVisible)
		if (options.currentValue && !head.some((item) => item.tz === options.currentValue)) {
			const selected = entries.find((item) => item.tz === options.currentValue)
			if (selected) {
				return {
					visible: [selected, ...head.slice(0, Math.max(0, options.maxVisible - 1))],
					totalMatched: entries.length,
				}
			}
		}
		return { visible: head, totalMatched: entries.length }
	}

	const normalizedOffsetQuery = q.replace(/^gmt/, 'utc')
	const prefixMatches: TimeZoneEntry[] = []
	const otherMatches: TimeZoneEntry[] = []

	for (const entry of entries) {
		const nameMatch = entry.lower.includes(q)
		const offsetMatch =
			entry.offsetLower.includes(normalizedOffsetQuery) ||
			(q.startsWith('+') || q.startsWith('-') ? entry.offsetLower.includes(q) : false)
		if (!nameMatch && !offsetMatch) continue
		if (entry.lower.startsWith(q) || entry.offsetLower === normalizedOffsetQuery) {
			prefixMatches.push(entry)
		} else {
			otherMatches.push(entry)
		}
	}

	const matched = [...prefixMatches, ...otherMatches]
	return {
		visible: matched.slice(0, options.maxVisible),
		totalMatched: matched.length,
	}
}
