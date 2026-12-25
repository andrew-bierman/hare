// Browser-safe query and wording for an organization's agent activity.
import type { Activity, ActivityRun } from '@hare/definition'
import { queryOptions } from '@tanstack/react-query'
import { apiClient, unwrap } from './api-client'

export const ACTIVITY_RANGES = [7, 30] as const
export type ActivityRange = (typeof ACTIVITY_RANGES)[number]

const LIVE_REFRESH_MS = 5_000
const IDLE_REFRESH_MS = 30_000

export const activityQuery = (orgId: string, days: ActivityRange) =>
	queryOptions({
		queryKey: ['activity', orgId, days] as const,
		queryFn: async (): Promise<Activity> =>
			unwrap(await (await apiClient()).v1.orgs({ orgId }).activity.get({ query: { days } })),
		enabled: Boolean(orgId),
		// Follows a run closely, and otherwise only often enough to notice one start.
		refetchInterval: (query) => (query.state.data?.live.length ? LIVE_REFRESH_MS : IDLE_REFRESH_MS),
	})

export const TRIGGER_LABELS: Record<ActivityRun['trigger'], string> = {
	chat: 'Chat',
	voice: 'Voice call',
	api: 'API',
	schedule: 'Schedule',
	webhook: 'Webhook',
	sub_agent: 'Sub-agent',
}

export const STATUS_LABELS: Record<ActivityRun['status'], string> = {
	running: 'Running',
	completed: 'Completed',
	error: 'Failed',
	aborted: 'Stopped',
	interrupted: 'Interrupted',
}

export const DELIVERY_LABELS: Record<
	NonNullable<Activity['triggers'][number]['lastDelivery']>,
	string
> = {
	accepted: 'Last delivery accepted',
	duplicate: 'Last delivery was a duplicate',
	rejected: 'Last delivery rejected',
}

/** A duration at a glance: `850ms`, `4.2s`, `3m 5s`, `1h 12m`. */
export function formatDuration(ms: number): string {
	if (ms < 1_000) return `${Math.round(ms)}ms`
	if (ms < 9_950) return `${(ms / 1_000).toFixed(1)}s`
	const seconds = Math.round(ms / 1_000)
	if (seconds < 60) return `${seconds}s`
	const minutes = Math.floor(seconds / 60)
	if (minutes < 60) return `${minutes}m ${seconds % 60}s`
	return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

/** How long ago `at` was: `just now`, `5m ago`, `3h ago`, `2d ago`. */
export function formatAgo(at: number, now: number): string {
	const minutes = Math.floor((now - at) / 60_000)
	if (minutes < 1) return 'just now'
	if (minutes < 60) return `${minutes}m ago`
	const hours = Math.floor(minutes / 60)
	return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`
}

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })

/** A count at a glance: `940`, `12.4K`, `3.1M`. */
export const formatCount = (value: number) => compact.format(value)

export const plural = (value: number, noun: string) =>
	`${formatCount(value)} ${noun}${value === 1 ? '' : 's'}`

/** `part` of `whole` as a percentage, or null when there is nothing to divide. Never rounds a miss to 0 % or 100 %. */
export function formatRate(part: number, whole: number): string | null {
	if (whole <= 0) return null
	const percent = (part / whole) * 100
	if (percent > 0 && percent < 1) return '<1%'
	if (percent > 99 && percent < 100) return '>99%'
	return `${Math.round(percent)}%`
}

/** Runs that finished on their own and worked, out of those that finished on their own; stopped runs don't count. */
export const successRate = (totals: Pick<Activity['totals'], 'completed' | 'failed'>) =>
	formatRate(totals.completed, totals.completed + totals.failed)

/** Whether the org pays Hare for anything: without a balance or recent spend, its own keys pay. */
export function isBilled(input: {
	mode: 'hosted' | 'self'
	status: 'active' | 'suspended'
	balanceMicroUsd: number
	recentSpendMicroUsd: number
}): boolean {
	if (input.status === 'suspended' || input.recentSpendMicroUsd > 0) return true
	return input.mode === 'hosted' && input.balanceMicroUsd !== 0
}
