import { useSyncExternalStore } from 'react'
import { formatCapReset } from '@/lib/format'

const noopSubscribe = () => () => {}

/** True only after client hydration completes; false during SSR and the first client render. */
export function useHydrated(): boolean {
	return useSyncExternalStore(
		noopSubscribe,
		() => true,
		() => false,
	)
}

/** Deterministic UTC timestamp string used during SSR and initial hydration. */
export function formatUtcDateTime(value: Date | number | string): string {
	return `${new Date(value).toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

/** Deterministic UTC clock time (HH:mm UTC) used during SSR and initial hydration. */
export function formatUtcTime(value: Date | number | string): string {
	return `${new Date(value).toISOString().slice(11, 16)} UTC`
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
				? date.toLocaleString(options ? 'en-US' : undefined, options)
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
			{hydrated
				? date.toLocaleString(undefined, {
						month: 'short',
						day: 'numeric',
						hour: 'numeric',
						minute: '2-digit',
					})
				: formatUtcDateTime(date)}
		</time>
	)
}
