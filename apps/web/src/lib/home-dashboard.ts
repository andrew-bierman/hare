// Pure O(N) indexing, filtering, and sorting helpers for the Home dashboard and activity cards.
import type { Activity, ActivityRun } from '@hare/definition'
import type { AgentListItem } from '@/lib/activity'

export interface HomeAgentInput {
	readonly id: string
	readonly name: string
	readonly modelId: string | null
}

export interface HomeModelOption {
	readonly id: string
	readonly label: string
}

export interface HomeLiveRunRef {
	readonly agentId: string
	readonly startedAt: number
}

export interface HomeTopAgentRef {
	readonly agentId: string
	readonly lastRunAt: number
}

/**
 * Indexes models, recent activity runs, and top-agent timestamps in O(A + M + R + T)
 * instead of performing nested `.find()` / `.reduce()` scans per agent row.
 */
export function buildHomeAgentSummaries(input: {
	agents: readonly HomeAgentInput[]
	models?: readonly HomeModelOption[]
	lastActivityByAgent?: Readonly<Record<string, number>>
	topAgents?: readonly HomeTopAgentRef[]
	liveRuns?: readonly HomeLiveRunRef[]
}): AgentListItem[] {
	const modelLabels = new Map<string, string>()
	if (input.models) {
		for (const model of input.models) {
			modelLabels.set(model.id, model.label)
		}
	}

	const topLastRunByAgent = new Map<string, number>()
	if (input.topAgents) {
		for (const top of input.topAgents) {
			const prev = topLastRunByAgent.get(top.agentId) ?? 0
			if (top.lastRunAt > prev) topLastRunByAgent.set(top.agentId, top.lastRunAt)
		}
	}

	const liveLatestByAgent = new Map<string, number>()
	if (input.liveRuns) {
		for (const run of input.liveRuns) {
			const prev = liveLatestByAgent.get(run.agentId) ?? 0
			if (run.startedAt > prev) liveLatestByAgent.set(run.agentId, run.startedAt)
		}
	}

	const spendActivity = input.lastActivityByAgent
	return input.agents.map((agent) => {
		const modelLabel =
			(agent.modelId ? modelLabels.get(agent.modelId) : undefined) ?? agent.modelId ?? 'No model'
		const lastActivity = Math.max(
			spendActivity?.[agent.id] ?? 0,
			topLastRunByAgent.get(agent.id) ?? 0,
			liveLatestByAgent.get(agent.id) ?? 0,
		)
		return {
			id: agent.id,
			name: agent.name,
			modelLabel,
			lastActivityMs: lastActivity > 0 ? lastActivity : null,
		}
	})
}

export type RecentRunStatusFilter = 'all' | 'completed' | 'failed' | 'stopped'
export type RecentRunTriggerFilter = 'all' | ActivityRun['trigger']

export interface RecentRunStatusCounts {
	readonly all: number
	readonly completed: number
	readonly failed: number
	readonly stopped: number
}

export function isFailedRunStatus(status: ActivityRun['status']): boolean {
	return status === 'error' || status === 'interrupted'
}

/**
 * Failed runs to list, newest first: the window's failures, plus any older one still among the latest runs
 * (`recent` reaches back past the window when little has run since).
 */
export function mergeFailedRuns(input: {
	recent: readonly ActivityRun[]
	failures: readonly ActivityRun[]
}): ActivityRun[] {
	const byId = new Map(input.failures.map((run) => [run.id, run]))
	for (const run of input.recent) {
		if (isFailedRunStatus(run.status) && !byId.has(run.id)) byId.set(run.id, run)
	}
	return [...byId.values()].sort((a, b) => b.startedAt - a.startedAt)
}

/** Single-pass status breakdown for RecentRuns filter pills. */
export function countRecentRunsByStatus(runs: readonly ActivityRun[]): RecentRunStatusCounts {
	let completed = 0
	let failed = 0
	let stopped = 0
	for (const run of runs) {
		if (run.status === 'completed') completed += 1
		else if (isFailedRunStatus(run.status)) failed += 1
		else if (run.status === 'aborted') stopped += 1
	}
	return { all: runs.length, completed, failed, stopped }
}

/** Returns distinct trigger kinds present in `runs`, preserving first-seen order. */
export function extractRecentRunTriggers(runs: readonly ActivityRun[]): ActivityRun['trigger'][] {
	const seen = new Set<ActivityRun['trigger']>()
	const ordered: ActivityRun['trigger'][] = []
	for (const run of runs) {
		if (!seen.has(run.trigger)) {
			seen.add(run.trigger)
			ordered.push(run.trigger)
		}
	}
	return ordered
}

/** Filters recent runs by status bucket and optional trigger kind. */
export function filterRecentRuns(
	runs: readonly ActivityRun[],
	filter: {
		status: RecentRunStatusFilter
		trigger: RecentRunTriggerFilter
	},
): ActivityRun[] {
	if (filter.status === 'all' && filter.trigger === 'all') return [...runs]
	return runs.filter((run) => {
		if (filter.trigger !== 'all' && run.trigger !== filter.trigger) return false
		switch (filter.status) {
			case 'all':
				return true
			case 'completed':
				return run.status === 'completed'
			case 'failed':
				return isFailedRunStatus(run.status)
			case 'stopped':
				return run.status === 'aborted'
		}
	})
}

/** Counts tools that experienced at least one failure in the current window. */
export function countFailingTools(tools: readonly Activity['tools'][number][]): number {
	let count = 0
	for (const tool of tools) {
		if (tool.failures > 0) count += 1
	}
	return count
}

/** Filters tool usage rows to only those with failures when `failuresOnly` is active. */
export function filterToolUse(
	tools: readonly Activity['tools'][number][],
	failuresOnly: boolean,
): Activity['tools'][number][] {
	if (!failuresOnly) return [...tools]
	return tools.filter((tool) => tool.failures > 0)
}

export type HomeAgentSort = 'recent' | 'name'

/** Filters and sorts Home dashboard agents by search query and activity/name ordering. */
export function filterAndSortHomeAgents(
	agents: readonly AgentListItem[],
	options: {
		query: string
		sort: HomeAgentSort
	},
): AgentListItem[] {
	const needle = options.query.trim().toLowerCase()
	const filtered = needle
		? agents.filter(
				(agent) =>
					agent.name.toLowerCase().includes(needle) ||
					agent.modelLabel.toLowerCase().includes(needle),
			)
		: [...agents]

	if (options.sort === 'name') {
		return filtered.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
	}

	return filtered.sort((a, b) => {
		const aTime = a.lastActivityMs ?? -1
		const bTime = b.lastActivityMs ?? -1
		if (aTime !== bTime) return bTime - aTime
		return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
	})
}
