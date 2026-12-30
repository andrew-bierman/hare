import { useSyncExternalStore } from 'react'
import { formatCapReset } from '@/lib/format'
import { browserTimeZone } from '@/lib/usage'

const noopSubscribe = () => () => {}

const defaultDateTimeFormatter = new Intl.DateTimeFormat()
const defaultTimeFormatter = new Intl.DateTimeFormat(undefined, {
	hour: 'numeric',
	minute: '2-digit',
})
const defaultDateFormatter = new Intl.DateTimeFormat()
const nextRunFormatter = new Intl.DateTimeFormat(undefined, {
	month: 'short',
	day: 'numeric',
	hour: 'numeric',
	minute: '2-digit',
})
const MAX_FORMATTER_CACHE = 64
const timeZoneTimeFormatters = new Map<string, Intl.DateTimeFormat>()
const customDateTimeFormatters = new Map<string, Intl.DateTimeFormat>()

function setBoundedFormatter(
	cache: Map<string, Intl.DateTimeFormat>,
	key: string,
	formatter: Intl.DateTimeFormat,
) {
	if (cache.size >= MAX_FORMATTER_CACHE) {
		const oldest = cache.keys().next().value
		if (oldest !== undefined) cache.delete(oldest)
	}
	cache.set(key, formatter)
}

function getTimeZoneTimeFormatter(timeZone: string): Intl.DateTimeFormat {
	let formatter = timeZoneTimeFormatters.get(timeZone)
	if (!formatter) {
		formatter = new Intl.DateTimeFormat(undefined, {
			hour: 'numeric',
			minute: '2-digit',
			timeZone,
		})
		setBoundedFormatter(timeZoneTimeFormatters, timeZone, formatter)
	}
	return formatter
}

export function formatLocalDateTimeWithOptions(
	date: Date,
	options: Intl.DateTimeFormatOptions,
): string {
	const key = JSON.stringify(options)
	let formatter = customDateTimeFormatters.get(key)
	if (!formatter) {
		formatter = new Intl.DateTimeFormat('en-US', options)
		setBoundedFormatter(customDateTimeFormatters, key, formatter)
	}
	return formatter.format(date)
}

export function formatNextRunLocal(date: Date): string {
	return nextRunFormatter.format(date)
}

/** True only after client hydration completes; false during SSR and the first client render. */
export function useHydrated(): boolean {
	return useSyncExternalStore(
		noopSubscribe,
		() => true,
		() => false,
	)
}

/** Hydration-safe browser IANA timezone (undefined on SSR/first client render). */
export function useBrowserTimeZone(): string | undefined {
	return useSyncExternalStore(noopSubscribe, browserTimeZone, () => undefined)
}

/** Deterministic UTC timestamp string used during SSR and initial hydration. */
export function formatUtcDateTime(value: Date | number | string): string {
	return `${new Date(value).toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

/** Deterministic UTC clock time (HH:mm UTC) used during SSR and initial hydration. */
export function formatUtcTime(value: Date | number | string): string {
	return `${new Date(value).toISOString().slice(11, 16)} UTC`
}

export function formatLocalTime(date: Date, timeZone?: string): string {
	return timeZone
		? getTimeZoneTimeFormatter(timeZone).format(date)
		: defaultTimeFormatter.format(date)
}

export function formatLocalDateTime(date: Date): string {
	return defaultDateTimeFormatter.format(date)
}

export function formatLocalDate(date: Date): string {
	return defaultDateFormatter.format(date)
}

/** "Resets at midnight <zone>", plus the live "(in 3h 12m)" countdown once hydrated (it changes every minute). */
export function useCapResetText(timeZone: string): string {
	const hydrated = useHydrated()
	const text = formatCapReset({ timeZone })
	return hydrated ? text : text.replace(/ \(in [^)]*\)$/, '')
}
