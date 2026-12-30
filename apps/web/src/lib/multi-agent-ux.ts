// Pure helpers for multi-agent delegation topology summaries and workflow run observability.
import {
	type AgentDefinition,
	isRunActive,
	type WorkflowRunStatus,
	type WorkflowStepRunView,
} from '@hare/definition'
import { isAwaitingApproval } from '@/lib/workflow-runs'

/** The schema's limit on declared sub-agents. */
export const MAX_SUB_AGENTS = 20

/** The schema's limit on inline workers. */
export const MAX_INLINE_WORKERS = 20

/** The schema's limit on tools in one worker's allowlist. */
export const MAX_WORKER_TOOLS = 10

/** The schema's regex for an inline worker name. */
export const INLINE_WORKER_NAME_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/

/** Default allowlist when creating a new inline worker. */
export const DEFAULT_INLINE_WORKER_TOOLS = ['workspace', 'toolSearch'] as const

/** Tool names that inline worker overrides enable at runtime. */
export const INLINE_WORKER_TOOL_OPTIONS = [
	{ id: 'workspace', label: 'Workspace' },
	{ id: 'toolSearch', label: 'Tool search' },
	{ id: 'webSearch', label: 'Web search' },
	{ id: 'webFetch', label: 'Web fetch' },
	{ id: 'historySearch', label: 'History search' },
	{ id: 'codeExecution', label: 'Code execution' },
	{ id: 'browser', label: 'Browser' },
] as const

const KNOWN_INLINE_WORKER_TOOLS = new Set<string>(INLINE_WORKER_TOOL_OPTIONS.map((t) => t.id))

export type InlineWorker = AgentDefinition['subAgents']['workers'][number]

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
	pausedCount: number
	missingCount: number
	workerCount: number
	maxWorkers: number
}

export interface SkippedSubAgent {
	agentId: string
	name: string
	reason: 'paused' | 'unavailable'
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
	entries: readonly AgentDefinition['subAgents']['agents'][number][]
	agentsById: ReadonlyMap<string, DelegatedAgentInfo>
	agentsLoaded?: boolean
	workerCount?: number
}): DelegationFleetSummary {
	const loaded = input.agentsLoaded ?? true
	let pausedCount = 0
	let missingCount = 0

	for (const entry of input.entries) {
		if (loaded) {
			const target = input.agentsById.get(entry.agentId)
			if (!target) missingCount += 1
			else if (target.status !== 'active') pausedCount += 1
		}
	}

	return {
		total: input.entries.length,
		max: MAX_SUB_AGENTS,
		pausedCount,
		missingCount,
		workerCount: input.workerCount ?? 0,
		maxWorkers: MAX_INLINE_WORKERS,
	}
}

/** Sub-agents that the runtime skips when building the delegate roster. */
export function deriveSkippedSubAgents(options: {
	entries: readonly AgentDefinition['subAgents']['agents'][number][]
	currentAgentId?: string
	agentsById: ReadonlyMap<string, DelegatedAgentInfo>
	agentsLoaded?: boolean
}): SkippedSubAgent[] {
	if (options.agentsLoaded === false) return []
	const skipped: SkippedSubAgent[] = []
	for (const entry of options.entries) {
		if (options.currentAgentId && entry.agentId === options.currentAgentId) continue
		const target = options.agentsById.get(entry.agentId)
		if (!target) {
			skipped.push({ agentId: entry.agentId, name: entry.agentId, reason: 'unavailable' })
		} else if (target.status !== 'active') {
			skipped.push({ agentId: entry.agentId, name: target.name, reason: 'paused' })
		}
	}
	return skipped
}

/** The instructions the runtime gives an inline worker when none are saved. */
export function defaultWorkerInstructions(name: string): string {
	return `You are worker "${name || 'worker'}". Complete the delegated task concisely and report the result.`
}

/** Picks the next unused slug: `worker`, `worker-2`, `worker-3`, ... */
export function uniqueInlineWorkerName(existingNames: readonly string[]): string {
	const taken = new Set(existingNames)
	if (!taken.has('worker')) return 'worker'
	let n = 2
	while (taken.has(`worker-${n}`)) n += 1
	return `worker-${n}`
}

/** Validates an inline worker name against the schema pattern and sibling uniqueness. */
export function inlineWorkerNameProblem(options: {
	name: string
	index: number
	workers: readonly { name: string }[]
}): string | null {
	const { name, index, workers } = options
	if (!name) return 'Enter a worker name.'
	if (!INLINE_WORKER_NAME_PATTERN.test(name)) {
		return 'Start with a lowercase letter and use only lowercase letters, numbers, hyphens, or underscores (up to 32 characters).'
	}
	const duplicate = workers.some((worker, i) => i !== index && worker.name === name)
	if (duplicate) return `Another worker is already named "${name}".`
	return null
}

/** Builds a new inline worker entry with schema defaults. */
export function createDefaultInlineWorker(
	existingWorkers: readonly { name: string }[],
): InlineWorker {
	return {
		name: uniqueInlineWorkerName(existingWorkers.map((w) => w.name)),
		templateId: 'worker',
		description: 'General worker',
		toolsAllowlist: [...DEFAULT_INLINE_WORKER_TOOLS],
		mode: 'wait',
	}
}

/** Splits a saved allowlist into tools the runtime understands and unknown saved names to preserve. */
export function splitWorkerTools(toolsAllowlist: readonly string[]): {
	known: string[]
	unknown: string[]
} {
	const known: string[] = []
	const unknown: string[] = []
	for (const tool of toolsAllowlist) {
		if (KNOWN_INLINE_WORKER_TOOLS.has(tool)) known.push(tool)
		else unknown.push(tool)
	}
	return { known, unknown }
}

/** One-line summary of the model a worker effectively uses. */
export function summarizeInlineWorkerEffective(options: {
	worker: Pick<InlineWorker, 'modelId'>
	parentModelLabel: string
	modelLabelForId: (id: string) => string
}): string {
	return options.worker.modelId
		? options.modelLabelForId(options.worker.modelId)
		: `${options.parentModelLabel} (same as this agent)`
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
		if (options.status === 'failed' && run.status !== 'failed' && run.status !== 'cancelled')
			return false
		if (!needle) return true
		return run.workflow.toLowerCase().includes(needle) || run.runId.toLowerCase().includes(needle)
	})
}
