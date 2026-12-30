// Pure triage, diagnostic formatting, and status helpers for background post-turn errors,
// admin reconcile runs, chat error alerts, and push notification readiness.
import type { PostTurnErrorRow } from '@/lib/hare-chat'
import { postTurnErrorLabel } from '@/lib/post-turn-errors'

/** Formats visible background post-turn errors into a copyable diagnostic text block. */
export function formatPostTurnErrorReport(rows: readonly PostTurnErrorRow[]): string {
	return rows
		.map((row) => {
			const ts = new Date(row.createdAt).toISOString()
			return `[${postTurnErrorLabel(row.kind)}] ${row.message} (${ts})`
		})
		.join('\n')
}

export type ReconcileStatusFilter = 'all' | 'issues'

export interface ReconcileRunLike {
	id: string
	status: string
	balanceDriftMicroUsd: number
}

export interface ReconcileRunSummary {
	total: number
	ok: number
	issues: number
	maxAbsDriftMicroUsd: number
}

/** Single-pass health summary over recent reconcile runs. */
export function summarizeReconcileRuns(runs: readonly ReconcileRunLike[]): ReconcileRunSummary {
	let ok = 0
	let issues = 0
	let maxAbsDriftMicroUsd = 0
	for (const run of runs) {
		if (run.status === 'ok') ok += 1
		else issues += 1
		const absDrift = Math.abs(run.balanceDriftMicroUsd)
		if (absDrift > maxAbsDriftMicroUsd) maxAbsDriftMicroUsd = absDrift
	}
	return { total: runs.length, ok, issues, maxAbsDriftMicroUsd }
}

/** Filters reconcile runs by `all` vs non-`ok` issues. */
export function filterReconcileRuns<T extends ReconcileRunLike>(
	runs: readonly T[],
	filter: ReconcileStatusFilter,
): T[] {
	if (filter === 'all') return [...runs]
	return runs.filter((run) => run.status !== 'ok')
}

export interface PushSubscriptionLike {
	endpoint: string
	enabled: boolean
	preview: boolean
}

export interface PushFleetSummary {
	totalDevices: number
	activeDevices: number
	otherDevices: number
}

/** Summarizes registered push notification devices for the current account. */
export function summarizePushDevices(
	subscriptions: readonly PushSubscriptionLike[],
	currentEndpoint: string | null | undefined,
): PushFleetSummary {
	let activeDevices = 0
	let currentCounted = 0
	for (const sub of subscriptions) {
		if (sub.enabled) activeDevices += 1
		if (currentEndpoint && sub.endpoint === currentEndpoint) currentCounted += 1
	}
	return {
		totalDevices: subscriptions.length,
		activeDevices,
		otherDevices: Math.max(0, subscriptions.length - currentCounted),
	}
}

/** Builds a concise, copyable diagnostic string for a chat error alert. */
export function formatChatErrorDetails(input: {
	agentName: string
	errorText: string
	rawMessage: string
}): string {
	const header = `${input.agentName}: ${input.errorText}`
	if (!input.rawMessage || input.rawMessage === input.errorText) return header
	return `${header}\nDetails: ${input.rawMessage}`
}
