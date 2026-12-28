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
const timeZoneTimeFormatters = new Map<string, Intl.DateTimeFormat>()

function getTimeZoneTimeFormatter(timeZone: string): Intl.DateTimeFormat {
	let formatter = timeZoneTimeFormatters.get(timeZone)
	if (!formatter) {
		formatter = new Intl.DateTimeFormat(undefined, {
			hour: 'numeric',
			minute: '2-digit',
			timeZone,
		})
		timeZoneTimeFormatters.set(timeZone, formatter)
	}
	return formatter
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

/** Renders a timestamp deterministically in UTC on SSR/hydration, then in the viewer's local locale/timezone. */
export function LocalDateTime({
	value,
	options,
}: {
	value: Date | number | string
	options?: Intl.DateTimeFormatOptions
}) {
	const hydrated = useHydrated()
	const date = new Date(value)
	return (
		<time dateTime={date.toISOString()}>
			{hydrated
				? options
					? new Intl.DateTimeFormat('en-US', options).format(date)
					: defaultDateTimeFormatter.format(date)
				: formatUtcDateTime(date)}
		</time>
	)
}

/** "Resets at midnight <zone>", plus the live "(in 3h 12m)" countdown once hydrated (it changes every minute). */
export function useCapResetText(timeZone: string): string {
	const hydrated = useHydrated()
	const text = formatCapReset({ timeZone })
	return hydrated ? text : text.replace(/ \(in [^)]*\)$/, '')
}

export function CapReset({ timeZone }: { timeZone: string }) {
	return <>{useCapResetText(timeZone)}</>
}

/**
 * Next-run time for a schedule: UTC on SSR/hydration (deterministic), then the
 * viewer's local time. The schedule itself fires in the agent's timezone;
 * this only changes how the instant is displayed.
 */
export function NextRunTime({ value }: { value: number | null }) {
	const hydrated = useHydrated()
	if (value === null) return <>—</>
	const date = new Date(value)
	return (
		<time dateTime={date.toISOString()}>
			{hydrated ? nextRunFormatter.format(date) : formatUtcDateTime(date)}
		</time>
	)
}
