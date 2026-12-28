import {
	formatLocalDateTime,
	formatLocalDateTimeWithOptions,
	formatNextRunLocal,
	formatUtcDateTime,
	useCapResetText,
	useHydrated,
} from '@/lib/local-time'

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
					? formatLocalDateTimeWithOptions(date, options)
					: formatLocalDateTime(date)
				: formatUtcDateTime(date)}
		</time>
	)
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
			{hydrated ? formatNextRunLocal(date) : formatUtcDateTime(date)}
		</time>
	)
}
