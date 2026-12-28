// Shared service-binding reader for MCP connection state, used by both `/api/v1` and `/mcp` via Workers RPC.
import { env } from 'cloudflare:workers'
import { OperationError } from '@hare/core'

export async function readMcpConnectionsViaBinding(input: {
	orgId: string
	agentId: string
	userId: string
}) {
	const response = await env.HARE_AGENTS.getMcpConnections(input)
	if (!response.ok) {
		throw new OperationError(response.status, response.message)
	}
	return response.result
}
