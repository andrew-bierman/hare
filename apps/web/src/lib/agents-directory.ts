// Pure summary, filtering, and sorting helpers for the Agents directory page.

export interface AgentDirectoryRow {
	id: string
	name: string
	templateId: string
	modelId: string | null
	status: string
}

export type AgentDirectoryStatusFilter = 'all' | 'active' | 'paused'
export type AgentDirectorySort = 'default' | 'name' | 'status'

export interface AgentDirectoryCounts {
	all: number
	active: number
	paused: number
}

/** Single-pass status counts for the Agents directory filter bar. */
export function summarizeAgentDirectory(
	agents: readonly AgentDirectoryRow[],
): AgentDirectoryCounts {
	let active = 0
	let paused = 0
	for (const agent of agents) {
		if (agent.status === 'active') active += 1
		else paused += 1
	}
	return { all: agents.length, active, paused }
}

/** Extracts distinct sorted template options present in the current agent list. */
export function collectAgentTemplates(
	agents: readonly AgentDirectoryRow[],
	templateTitle: (id: string) => string,
): Array<{ id: string; title: string; count: number }> {
	const counts = new Map<string, number>()
	for (const agent of agents) {
		counts.set(agent.templateId, (counts.get(agent.templateId) ?? 0) + 1)
	}
	return [...counts.entries()]
		.map(([id, count]) => ({ id, title: templateTitle(id), count }))
		.sort((a, b) => b.count - a.count || a.title.localeCompare(b.title))
}

/** Filters and sorts agent directory rows without mutating the input array. */
export function filterAndSortAgents<T extends AgentDirectoryRow>(
	agents: readonly T[],
	options: {
		search: string
		status: AgentDirectoryStatusFilter
		templateId: string
		sort: AgentDirectorySort
		templateTitle: (id: string) => string
		modelLabel: (id: string | null) => string
	},
): T[] {
	const q = options.search.trim().toLowerCase()
	const filtered = agents.filter((agent) => {
		if (options.status === 'active' && agent.status !== 'active') return false
		if (options.status === 'paused' && agent.status === 'active') return false
		if (options.templateId !== 'all' && agent.templateId !== options.templateId) return false
		if (!q) return true
		return (
			agent.name.toLowerCase().includes(q) ||
			options.templateTitle(agent.templateId).toLowerCase().includes(q) ||
			options.modelLabel(agent.modelId).toLowerCase().includes(q)
		)
	})

	if (options.sort === 'name') {
		return [...filtered].sort((a, b) => a.name.localeCompare(b.name))
	}
	if (options.sort === 'status') {
		return [...filtered].sort((a, b) => {
			const rankA = a.status === 'active' ? 0 : 1
			const rankB = b.status === 'active' ? 0 : 1
			return rankA - rankB || a.name.localeCompare(b.name)
		})
	}
	return filtered
}
