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

/** Why a webhook delivery was rejected, to follow "Last rejected …: ". */
export const REJECTION_LABELS: Record<
	NonNullable<Activity['triggers'][number]['lastRejectionReason']>,
	string
> = {
	missing_headers: 'missing signature headers',
	invalid_timestamp: 'invalid timestamp',
	timestamp_out_of_window: 'timestamp too old or too new',
	no_v1_signature: 'no v1 signature',
	invalid_secret: 'unusable signing secret',
	signature_mismatch: 'signature did not match',
	member_left: 'its member left the organization',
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

/** Live elapsed time since `since`: `0s`, `45s`, `2m 5s`, `1h 12m`. */
export function formatElapsed(since: number, now: number): string {
	const seconds = Math.max(0, Math.floor((now - since) / 1_000))
	return seconds < 60 ? `${seconds}s` : formatDuration(seconds * 1_000)
}

export interface ActivityStatItem {
	readonly label: string
	readonly value: string
	readonly note: string
}

/** Derives the five summary stat tiles shown in `ActivityStats`. */
export function buildActivityStats(totals: Activity['totals']): ActivityStatItem[] {
	const toolFailureRate = formatRate(totals.toolFailures, totals.toolCalls)
	return [
		{
			label: 'Runs',
			value: formatCount(totals.runs),
			note: totals.stopped > 0 ? `${formatCount(totals.stopped)} stopped` : 'Finished',
		},
		{
			label: 'Success rate',
			value: successRate(totals) ?? '—',
			note: `${formatCount(totals.failed)} failed`,
		},
		{
			label: 'Median duration',
			value: totals.medianDurationMs === null ? '—' : formatDuration(totals.medianDurationMs),
			note: 'Completed runs',
		},
		{
			label: 'Tokens',
			value: formatCount(totals.inputTokens + totals.outputTokens),
			note: `${formatCount(totals.outputTokens)} output`,
		},
		{
			label: 'Tool failures',
			value: toolFailureRate ?? '—',
			note: `of ${plural(totals.toolCalls, 'call')}`,
		},
	]
}

/** Secondary line for a recent run row: status, trigger, and tool-call count when present. */
export function formatRecentRunDetail(
	run: Pick<ActivityRun, 'status' | 'trigger' | 'toolCalls'>,
): string {
	const parts = [STATUS_LABELS[run.status], TRIGGER_LABELS[run.trigger]]
	if (run.toolCalls > 0) parts.push(plural(run.toolCalls, 'tool call'))
	return parts.join(' · ')
}

/** Secondary line for a trigger row: kind, disabled state, and latest delivery status. */
export function formatTriggerDetail(
	trigger: Pick<Activity['triggers'][number], 'kind' | 'enabled' | 'lastDelivery'>,
): string {
	const parts = [TRIGGER_LABELS[trigger.kind]]
	if (trigger.enabled === false) parts.push('Off')
	if (trigger.lastDelivery) parts.push(DELIVERY_LABELS[trigger.lastDelivery])
	return parts.join(' · ')
}

export interface AgentListItem {
	readonly id: string
	readonly name: string
	readonly modelLabel: string
	readonly lastActivityMs: number | null
}

/** Shallow equality for `AgentList` items so parent `.map()` calls don't force re-renders. */
export function areAgentListsEqual(
	prev: ReadonlyArray<AgentListItem>,
	next: ReadonlyArray<AgentListItem>,
): boolean {
	if (prev === next) return true
	if (prev.length !== next.length) return false
	for (let i = 0; i < prev.length; i += 1) {
		const a = prev[i]
		const b = next[i]
		if (
			!a ||
			!b ||
			a.id !== b.id ||
			a.name !== b.name ||
			a.modelLabel !== b.modelLabel ||
			a.lastActivityMs !== b.lastActivityMs
		) {
			return false
		}
	}
	return true
}
