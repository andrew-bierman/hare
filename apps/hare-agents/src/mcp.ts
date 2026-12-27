// Internal Workers RPC handler for `HareAgents.getMcpConnections` (unreachable over HTTP).
import { createDb, hasMemberAccess, loadAgentTurn, loadMemberAccess } from '@hare/data'
import { connectInstanceName } from '@hare/data/connect'
import type { McpServerConnection } from '@hare/definition'
import { z } from 'zod'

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

	const db = createDb(env.DB)
	const [agent, access] = await Promise.all([
		loadAgentTurn(db, agentId),
		loadMemberAccess(db, { agentId, userId }),
	])
	if (!agent || agent.organizationId !== orgId) {
		return { ok: false, status: 'NOT_FOUND', message: 'Agent not found.' }
	}
	if (!hasMemberAccess(access)) {
		return { ok: false, status: 'FORBIDDEN', message: 'Not a member of this organization.' }
	}
	if (agent.status === 'suspended') {
		return { ok: false, status: 'FORBIDDEN', message: 'This agent is suspended.' }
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
