// Shared memoized row, timestamp, and card-section primitives for Home dashboard activity cards.
import { Link } from '@tanstack/react-router'
import { memo, type ReactNode, useCallback, useMemo, useSyncExternalStore } from 'react'
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from '@/components/ui/card'
import { formatAgo, formatElapsed, formatRate } from '@/lib/activity'
import { formatUtcDateTime } from '@/lib/local-time'
import { getSecondTickerSnapshot, subscribeSecondTicker } from '@/lib/tool-call-summary'

const getElapsedServerSnapshot = (): string | null => null

/**
 * Relative timestamp backed by the shared 1s ticker via `useSyncExternalStore`.
 * Renders deterministic UTC during SSR/hydration and skips re-renders until the label changes.
 */
export const Ago = memo(function Ago({ at }: { at: number }) {
	const { utc, iso } = useMemo(
		() => ({ utc: formatUtcDateTime(at), iso: new Date(at).toISOString() }),
		[at],
	)
	const getSnapshot = useCallback(() => formatAgo(at, getSecondTickerSnapshot()), [at])
	const getServerSnapshot = useCallback(() => utc, [utc])
	const label = useSyncExternalStore(subscribeSecondTicker, getSnapshot, getServerSnapshot)
	return (
		<time dateTime={iso} title={utc}>
			{label}
		</time>
	)
})

/**
 * Live elapsed counter backed by the shared 1s ticker via `useSyncExternalStore`.
 * Returns null until hydrated so server and client markup match.
 */
export const Elapsed = memo(function Elapsed({ since }: { since: number }) {
	const getSnapshot = useCallback(() => formatElapsed(since, getSecondTickerSnapshot()), [since])
	const label = useSyncExternalStore(subscribeSecondTicker, getSnapshot, getElapsedServerSnapshot)
	if (label === null) return null
	return <span>{label}</span>
})

export function Section({
	title,
	description,
	action,
	children,
}: {
	title: string
	description?: string
	action?: ReactNode
	children: ReactNode
}) {
	return (
		<Card role="region" aria-label={title}>
			<CardHeader>
				<CardTitle>{title}</CardTitle>
				{description ? <CardDescription>{description}</CardDescription> : null}
				{action ? <CardAction>{action}</CardAction> : null}
			</CardHeader>
			<CardContent>{children}</CardContent>
		</Card>
	)
}

export const Rows = ({ children }: { children: ReactNode }) => (
	<ul className="-my-2.5 divide-y">{children}</ul>
)

/** One line of a section: what it is, a muted line under it, and a figure at the end. */
export function Row({
	icon,
	title,
	detail,
	extra,
	value,
	note,
	action,
}: {
	icon?: ReactNode
	title: ReactNode
	detail: ReactNode
	/** A muted line under the detail that always shows in full; the detail stops after two lines. */
	extra?: ReactNode
	value?: ReactNode
	note?: ReactNode
	/** A control at the very end of the line. */
	action?: ReactNode
}) {
	const hasValue = value !== undefined && value !== null
	const hasNote = note !== undefined && note !== null
	return (
		<li className="flex items-center gap-3 py-2.5 text-sm">
			{icon}
			<div className="min-w-0 flex-1">
				<div className="truncate font-medium" title={typeof title === 'string' ? title : undefined}>
					{title}
				</div>
				<div className="line-clamp-2 text-muted-foreground wrap-anywhere">{detail}</div>
				{extra ? <div className="text-muted-foreground wrap-anywhere">{extra}</div> : null}
			</div>
			{hasValue || hasNote ? (
				<div className="shrink-0 text-right tabular-nums">
					{hasValue ? <div>{value}</div> : null}
					{hasNote ? <div className="text-muted-foreground">{note}</div> : null}
				</div>
			) : null}
			{action}
		</li>
	)
}

export const AgentLink = memo(function AgentLink({
	agentId,
	agentName,
}: {
	agentId: string
	agentName: string
}) {
	return (
		<Link
			to="/chat/$agentId"
			params={{ agentId }}
			title={agentName}
			className="block truncate hover:underline"
		>
			{agentName}
		</Link>
	)
})

export const Quiet = ({ children }: { children: ReactNode }) => (
	<p className="text-sm text-muted-foreground">{children}</p>
)

/** Failures as text, red only when there are some. */
export const Failures = memo(function Failures({
	failed,
	total,
}: {
	failed: number
	total: number
}) {
	return failed > 0 ? (
		<span className="text-destructive">{formatRate(failed, total)} failed</span>
	) : (
		<>No failures</>
	)
})
