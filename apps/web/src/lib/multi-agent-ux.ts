// Pure helpers for multi-agent delegation topology summaries, milestone validation, and workflow run observability.
import { isRunActive, type WorkflowRunStatus, type WorkflowStepRunView } from '@hare/definition'
import { MAX_MILESTONE_NAMES, type SubAgentEntry } from '@/lib/sub-agent-milestones'
import { isAwaitingApproval } from '@/lib/workflow-runs'

export const MAX_SUB_AGENTS = 5

export interface DelegatedAgentInfo {
	id: string
	name: string
	status: string
	modelId?: string | null
	templateId?: string
}

export interface DelegationFleetSummary {
	total: number
	max: number
	waitCount: number
	backgroundCount: number
	withMilestonesCount: number
	totalMilestones: number
	pausedCount: number
	missingCount: number
	overMilestoneLimitCount: number
}

export interface WorkflowRunProgress {
	total: number
	completed: number
	running: number
	failed: number
	waitingApproval: number
	waitingOther: number
	pending: number
	skipped: number
	cancelled: number
	progressPct: number
}

export type WorkflowRunFilterStatus = 'all' | 'active' | 'completed' | 'failed'

export interface WorkflowRunSummaryLike {
	runId: string
	workflow: string
	status: WorkflowRunStatus
}

/** Formats millisecond limits into compact human-readable durations (`Off`, `5m`, `1h 30m`). */
export function formatCompactDurationMs(ms: number | undefined): string {
	if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return 'Off'
	const totalMinutes = Math.round(ms / 60_000)
	if (totalMinutes < 1) return `${Math.max(1, Math.round(ms / 1000))}s`
	if (totalMinutes < 60) return `${totalMinutes}m`
	const hours = Math.floor(totalMinutes / 60)
	const minutes = totalMinutes % 60
	return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`
}

/** Summarizes an agent's sub-agent delegation graph, highlighting paused or missing targets. */
export function summarizeDelegationFleet(input: {
	entries: readonly SubAgentEntry[]
	agentsById: ReadonlyMap<string, DelegatedAgentInfo>
	agentsLoaded?: boolean
}): DelegationFleetSummary {
	const loaded = input.agentsLoaded ?? true
	let waitCount = 0
	let backgroundCount = 0
	let withMilestonesCount = 0
	let totalMilestones = 0
	let pausedCount = 0
	let missingCount = 0
	let overMilestoneLimitCount = 0

	for (const entry of input.entries) {
		if (entry.mode === 'background') backgroundCount += 1
		else waitCount += 1

		const milestoneCount = entry.milestones?.names.length ?? 0
		if (milestoneCount > 0) {
			withMilestonesCount += 1
			totalMilestones += milestoneCount
		}
		if (milestoneCount > MAX_MILESTONE_NAMES) {
			overMilestoneLimitCount += 1
		}

		if (loaded) {
			const target = input.agentsById.get(entry.agentId)
			if (!target) missingCount += 1
			else if (target.status !== 'active') pausedCount += 1
		}
	}

	return {
		total: input.entries.length,
		max: MAX_SUB_AGENTS,
		waitCount,
		backgroundCount,
		withMilestonesCount,
		totalMilestones,
		pausedCount,
		missingCount,
		overMilestoneLimitCount,
	}
}

/** Aggregates step states in a workflow run to render an accurate progress bar and breakdown badges. */
export function summarizeWorkflowRunSteps(
	steps: readonly WorkflowStepRunView[],
): WorkflowRunProgress {
	let completed = 0
	let running = 0
	let failed = 0
	let waitingApproval = 0
	let waitingOther = 0
	let pending = 0
	let skipped = 0
	let cancelled = 0

	for (const step of steps) {
		if (isAwaitingApproval(step)) {
			waitingApproval += 1
			continue
		}
		switch (step.status) {
			case 'completed':
				completed += 1
				break
			case 'running':
				running += 1
				break
			case 'failed':
				failed += 1
				break
			case 'waiting':
				waitingOther += 1
				break
			case 'skipped':
				skipped += 1
				break
			case 'cancelled':
				cancelled += 1
				break
			default:
				pending += 1
				break
		}
	}

	const total = steps.length
	const doneCount = completed + skipped
	const progressPct = total > 0 ? Math.round((doneCount / total) * 100) : 0

	return {
		total,
		completed,
		running,
		failed,
		waitingApproval,
		waitingOther,
		pending,
		skipped,
		cancelled,
		progressPct,
	}
}

/** Filters workflow runs by status category and case-insensitive workflow name or run ID search. */
export function filterWorkflowRuns<T extends WorkflowRunSummaryLike>(
	runs: readonly T[],
	options: {
		status: WorkflowRunFilterStatus
		query?: string
	},
): T[] {
	const needle = (options.query ?? '').trim().toLowerCase()
	return runs.filter((run) => {
		if (options.status === 'active' && !isRunActive(run.status)) return false
		if (options.status === 'completed' && run.status !== 'completed') return false
		if (options.status === 'failed' && run.status !== 'failed') return false
		if (!needle) return true
		return run.workflow.toLowerCase().includes(needle) || run.runId.toLowerCase().includes(needle)
	})
}
