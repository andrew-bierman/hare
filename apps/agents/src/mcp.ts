// Internal Workers RPC handler for `HareAgents.getMcpConnections` (unreachable over HTTP).
import { createDb, loadAgentAccess } from '@hare/data'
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

	const agent = await loadAgentAccess(createDb(env.DB), {
		agentId,
		organizationId: orgId,
		checkBlocked: true,
	})
	if (!agent) {
		return { ok: false, status: 'NOT_FOUND', message: 'Agent not found.' }
	}
	if (agent.blocked) {
		return { ok: false, status: 'FORBIDDEN', message: agent.blocked.message }
	}
	if (!agent.activeVersionId) {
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

export type SqlExec = <T = Record<string, unknown>>(
	strings: TemplateStringsArray,
	...values: (string | number | boolean | null)[]
) => T[]

/** Keeps secret values out of MCP connection-error logs. */
export function redactMcpSecrets(error: unknown, secrets: string[]): string {
	let message = error instanceof Error ? error.message : String(error)
	if (secrets.length === 0) return message
	for (const secret of secrets) {
		if (secret && message.includes(secret)) {
			message = message.replaceAll(secret, '[redacted]')
		}
	}
	return message
}

/**
 * Durable Object SQLite store for MCP header secret fingerprints (`hare_mcp_secret_state`).
 * Memoizes fingerprints per server in memory to avoid repeated SQLite reads/no-op writes during sync.
 */
export class HareMcpSecretStateStore {
	readonly #sql: SqlExec
	readonly #cache = new Map<string, string | null>()
	#ready = false

	constructor(sql: SqlExec) {
		this.#sql = sql
	}

	ensureTable() {
		if (this.#ready) return
		this.#sql`CREATE TABLE IF NOT EXISTS hare_mcp_secret_state (
			server_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL)`
		this.#ready = true
	}

	get(serverId: string): string | null {
		const cached = this.#cache.get(serverId)
		if (cached !== undefined) return cached
		this.ensureTable()
		const [row] = this.#sql<{ fingerprint: string }>`SELECT fingerprint FROM hare_mcp_secret_state
			WHERE server_id = ${serverId}`
		const value = row?.fingerprint ?? null
		this.#cache.set(serverId, value)
		return value
	}

	set(serverId: string, fingerprint: string) {
		if (this.#cache.get(serverId) === fingerprint) return
		this.ensureTable()
		this
			.#sql`INSERT INTO hare_mcp_secret_state (server_id, fingerprint) VALUES (${serverId}, ${fingerprint})
			ON CONFLICT(server_id) DO UPDATE SET fingerprint = excluded.fingerprint`
		this.#cache.set(serverId, fingerprint)
	}

	clear(serverId: string) {
		if (this.#cache.has(serverId) && this.#cache.get(serverId) === null) return
		this.ensureTable()
		this.#sql`DELETE FROM hare_mcp_secret_state WHERE server_id = ${serverId}`
		this.#cache.set(serverId, null)
	}
}
