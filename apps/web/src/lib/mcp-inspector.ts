// Pure diagnostics, tool-filtering, and context-drawer filtering helpers for live MCP server connections.
import type { McpAuthState, McpServerStatus, SubAgentMcpStatus } from '@hare/definition'

export type McpContextFilter = 'all' | 'attention' | 'connected'

export interface McpServerDiagnostics {
	transportLabel: string | null
	authLabel: string | null
	toolCount: number | null
	tools: string[]
	recentTools: ReadonlySet<string>
	needsAttention: boolean
	isConnected: boolean
}

export interface FilteredMcpTool {
	name: string
	recent: boolean
}

const MCP_AUTH_STATE_LABELS: Record<McpAuthState, string> = {
	none: 'No sign-in',
	authenticated: 'Signed in',
	authenticating: 'Sign-in pending',
	expired: 'Session expired',
}

const MCP_TRANSPORT_LABELS: Record<NonNullable<McpServerStatus['transport']>, string> = {
	auto: 'Auto',
	sse: 'SSE',
	'streamable-http': 'Streamable HTTP',
}

/** Extracts display-ready diagnostics from a live MCP server status payload. */
export function inspectMcpServer(status: McpServerStatus): McpServerDiagnostics {
	const tools = Array.isArray(status.tools) ? status.tools.filter((t) => t.trim().length > 0) : []
	const recentTools = new Set(
		Array.isArray(status.recentToolsUsed) ? status.recentToolsUsed.filter(Boolean) : [],
	)
	const toolCount =
		typeof status.toolCount === 'number' ? status.toolCount : tools.length > 0 ? tools.length : null
	const isConnected = status.state === 'ready' || status.state === 'connected'
	const needsAttention =
		status.state === 'authenticating' || status.state === 'failed' || status.state === 'rejected'

	return {
		transportLabel: status.transport ? MCP_TRANSPORT_LABELS[status.transport] : null,
		authLabel: status.authState ? MCP_AUTH_STATE_LABELS[status.authState] : null,
		toolCount,
		tools,
		recentTools,
		needsAttention,
		isConnected,
	}
}

/** Filters discovered MCP tool names by substring query, sorting recently used tools first. */
export function filterMcpTools(
	tools: readonly string[],
	query: string,
	recentTools: ReadonlySet<string> = new Set(),
): FilteredMcpTool[] {
	const needle = query.trim().toLowerCase()
	const matched = needle ? tools.filter((name) => name.toLowerCase().includes(needle)) : [...tools]

	return matched
		.map((name) => ({ name, recent: recentTools.has(name) }))
		.sort((a, b) => {
			if (a.recent !== b.recent) return a.recent ? -1 : 1
			return a.name.localeCompare(b.name)
		})
}

function matchesServerFilter(
	status: McpServerStatus,
	needle: string,
	filter: McpContextFilter,
	extraHaystack = '',
): boolean {
	const diag = inspectMcpServer(status)
	if (filter === 'attention' && !diag.needsAttention) return false
	if (filter === 'connected' && !diag.isConnected) return false
	if (!needle) return true

	if (status.name.toLowerCase().includes(needle)) return true
	if (status.url.toLowerCase().includes(needle)) return true
	if (status.error?.toLowerCase().includes(needle)) return true
	if (extraHaystack && extraHaystack.toLowerCase().includes(needle)) return true
	return diag.tools.some((tool) => tool.toLowerCase().includes(needle))
}

/** Filters own and sub-agent MCP server lists by search query (name, URL, tool, or error) and state. */
export function filterMcpContextServers(input: {
	own: readonly McpServerStatus[]
	subAgents: readonly SubAgentMcpStatus[]
	query: string
	filter: McpContextFilter
}): {
	own: McpServerStatus[]
	subAgents: SubAgentMcpStatus[]
	matchedCount: number
} {
	const needle = input.query.trim().toLowerCase()
	const own = input.own.filter((status) => matchesServerFilter(status, needle, input.filter))
	const subAgents: SubAgentMcpStatus[] = []
	let matchedCount = own.length

	for (const sub of input.subAgents) {
		const servers = sub.servers.filter((status) =>
			matchesServerFilter(status, needle, input.filter, sub.agentName),
		)
		if (servers.length > 0) {
			subAgents.push({ ...sub, servers })
			matchedCount += servers.length
		}
	}

	return { own, subAgents, matchedCount }
}
