// One MCP server of an agent's definition as the signed-in member's own agent instance sees it.
// The states come from the Agents SDK's client connection state machine (`getMcpServers()`), so a
// state the SDK adds or renames is a type error here rather than a silently unhandled string.
import type { MCPServersState } from 'agents'

/**
 * The SDK's connection state, plus `rejected` when hare refuses the server's URL and `disconnected`
 * when the member disconnected it themselves.
 */
export type McpConnectionState =
	| MCPServersState['servers'][string]['state']
	| 'rejected'
	| 'disconnected'

export type McpAuthState = 'none' | 'authenticated' | 'authenticating' | 'expired'

/** One of the definition's MCP servers as this member's instance sees it. */
export interface McpServerStatus {
	name: string
	url: string
	state: McpConnectionState
	/** Where this member signs in, while the server is authenticating. */
	authUrl: string | null
	/** May hold provider text: render as plain text only. */
	error: string | null
	transport?: 'streamable-http' | 'sse' | 'auto'
	authState?: McpAuthState
	lastCheckedAt?: string | null
	lastConnectedAt?: string | null
	toolCount?: number
	tools?: string[]
	recentToolsUsed?: string[]
	disabled?: boolean
}

/**
 * The same row without the member's sign-in URL, for surfaces that must never carry one: a sign-in
 * URL authorizes a third-party account as that member.
 */
export type McpServerConnection = Omit<McpServerStatus, 'authUrl'>

/** One sub-agent's servers, as the member's own instance of that agent sees them. */
export interface SubAgentMcpStatus {
	agentId: string
	agentName: string
	servers: McpServerStatus[]
}

/**
 * Whether the member has to do something before the agent can use this server: sign in at the
 * server, retry a failed connection, or fix a URL hare refuses. A server that is ready or still
 * connecting needs nothing, so surfaces can leave it out.
 */
export function mcpNeedsAction(status: Pick<McpServerStatus, 'state'>): boolean {
	return (
		status.state === 'authenticating' || status.state === 'failed' || status.state === 'rejected'
	)
}
