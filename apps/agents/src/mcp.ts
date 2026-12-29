// Internal Workers RPC handler for `HareAgents.getMcpConnections` (unreachable over HTTP).
import { createDb, loadAgentTurn } from '@hare/data'
import { connectInstanceName } from '@hare/data/connect'
import type { McpServerConnection, McpServerStatus } from '@hare/definition'
import { z } from 'zod'

/**
 * Checks `#707` `disabled` and `authState` / `state` before spawning a background MCP tool run.
 * Returns null when the server is callable, or a human-readable refusal reason otherwise.
 */
export function mcpToolRefusalReason(status: McpServerStatus | undefined): string | null {
	if (!status) return 'MCP server is not configured.'
	if (status.disabled) return `MCP server "${status.name}" is disabled.`
	if (status.authState === 'authenticating' || status.authState === 'expired') {
		return `MCP server "${status.name}" requires authentication (${status.authState}).`
	}
	if (
		status.state === 'authenticating' ||
		status.state === 'failed' ||
		status.state === 'rejected'
	) {
		return `MCP server "${status.name}" is not connected (${status.state}).`
	}
	return null
}

const InternalInput = z.object({
	orgId: z.string().min(1),
	agentId: z.string().min(1),
	userId: z.string().min(1),
})

export type McpConnectionsRpcInput = z.input<typeof InternalInput>

export type McpConnectionsRpcErrorStatus = 'BAD_REQUEST' | 'FORBIDDEN' | 'NOT_FOUND'

export type McpConnectionsRpcResult = { servers: McpServerConnection[] }

export type McpConnectionsRpcResponse =
	| { ok: true; result: McpConnectionsRpcResult }
	| { ok: false; status: McpConnectionsRpcErrorStatus; message: string }

/**
 * Reads the signed-in member's connection to each of an agent's MCP servers from that member's own
 * `HareChat` instance, so a connection (and the token behind it) never crosses members. The caller
 * names the org and the user; both are checked here against the agent row as well as by the caller.
 */
export async function readMcpConnections(
	raw: McpConnectionsRpcInput,
	env: Env,
): Promise<McpConnectionsRpcResponse> {
	const parsed = InternalInput.safeParse(raw)
	if (!parsed.success) {
		return {
			ok: false,
			status: 'BAD_REQUEST',
			message: parsed.error.issues.map((i) => i.message).join('; ') || 'Invalid request.',
		}
	}
	const { orgId, agentId, userId } = parsed.data

	const agent = await loadAgentTurn(createDb(env.DB), agentId)
	if (!agent || agent.organizationId !== orgId) {
		return { ok: false, status: 'NOT_FOUND', message: 'Agent not found.' }
	}
	if (agent.blocked) {
		return { ok: false, status: 'FORBIDDEN', message: agent.blocked.message }
	}
	if (!agent.versionId || agent.versionNumber === null) {
		return { ok: false, status: 'BAD_REQUEST', message: 'This agent has no saved version.' }
	}

	const stub = env.HareChat.get(env.HareChat.idFromName(connectInstanceName(agentId, userId)))
	const servers = await stub.getMcpStatus()
	return {
		ok: true,
		// The sign-in URL stops here: only the member's own socket carries one, so no caller of this RPC
		// can hand a URL that authorizes a third-party account as the member to someone else.
		result: {
			servers: servers.map(({ name, url, state, error }) => ({ name, url, state, error })),
		},
	}
}
