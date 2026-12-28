import { mcpNeedsAction, type McpServerStatus, type SubAgentMcpStatus } from '@hare/definition'

/** One server the member still has to act on, on this agent or on one of its sub-agents. */
export interface McpNoticeRow {
	status: McpServerStatus
	subAgent?: { id: string; name: string }
}

/** This agent's servers needing action, then each sub-agent's. */
export function mcpNoticeRows({
	own,
	subAgents,
}: {
	own: McpServerStatus[]
	subAgents: SubAgentMcpStatus[]
}): McpNoticeRow[] {
	return [
		...own.filter(mcpNeedsAction).map((status) => ({ status })),
		...subAgents.flatMap(({ agentId, agentName, servers }) =>
			servers
				.filter(mcpNeedsAction)
				.map((status) => ({ status, subAgent: { id: agentId, name: agentName } })),
		),
	]
}

/**
 * How often to re-read sub-agent servers: a sign-in finishing there is broadcast to that agent's sockets,
 * not this one, so it is polled while any of them is unfinished.
 */
export function subAgentMcpRefetchInterval(subAgents: SubAgentMcpStatus[] | undefined) {
	const unfinished = subAgents?.some(({ servers }) =>
		servers.some((s) => s.state !== 'ready' && s.state !== 'rejected'),
	)
	return unfinished ? 5_000 : false
}

/** What the notice is about: the servers needing action and why, so a new problem shows it again. */
export function mcpNoticeSignature(rows: McpNoticeRow[]): string {
	return rows
		.map(({ status, subAgent }) =>
			[subAgent?.id, status.name, status.state].filter(Boolean).join(':'),
		)
		.sort()
		.join('|')
}
