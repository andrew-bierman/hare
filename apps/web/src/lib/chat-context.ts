import { mcpNeedsAction, type McpServerStatus, type SubAgentMcpStatus } from '@hare/definition'

export interface McpConnectionsSummary {
	totalServers: number
	connectedServers: number
	needingAction: number
	totalTools: number
}

function isConnectedState(state: McpServerStatus['state']): boolean {
	return state === 'ready' || state === 'connected'
}

/** Summarizes connected MCP servers, available tools, and servers needing user action. */
export function summarizeMcpConnections({
	own,
	subAgents,
}: {
	own: readonly McpServerStatus[]
	subAgents: readonly SubAgentMcpStatus[]
}): McpConnectionsSummary {
	const all = [...own, ...subAgents.flatMap((sub) => sub.servers)]
	let connectedServers = 0
	let needingAction = 0
	let totalTools = 0
	for (const server of all) {
		if (isConnectedState(server.state)) {
			connectedServers++
			if (typeof server.toolCount === 'number' && server.toolCount > 0) {
				totalTools += server.toolCount
			}
		} else if (mcpNeedsAction(server)) {
			needingAction++
		}
	}
	return {
		totalServers: all.length,
		connectedServers,
		needingAction,
		totalTools,
	}
}
