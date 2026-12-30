// An agent's MCP servers and the signed-in member's connection to each, read through the agent's
// own instance. Tokens never leave that instance: this returns state, never a credential.
import { agents } from '@hare/data/schema'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { defineOperation, OperationError } from './operation'
import { AgentIdInput } from './schemas'

export const McpConnectionSchema = z.object({
	name: z.string(),
	url: z.string(),
	/** The Agents SDK's connection state, or `rejected` when hare refuses the URL. */
	state: z.string(),
	/** The member has to sign in at this server before the agent can use its tools. */
	needsSignIn: z.boolean(),
	/** May hold provider text: render as plain text only. */
	error: z.string().nullable(),
})

export const McpConnectionsOutput = z.object({ servers: z.array(McpConnectionSchema) })

export const getMcpConnectionsOp = defineOperation({
	name: 'getMcpConnections',
	summary: "List an agent's MCP servers and the signed-in member's connection to each",
	permission: { kind: 'org' },
	mutates: false,
	http: { method: 'GET', path: '/orgs/:orgId/agents/:agentId/mcp-connections' },
	input: AgentIdInput,
	output: McpConnectionsOutput,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')

		// The org comes from the session; the agent must belong to it.
		const [row] = await ctx.db
			.select({ agentId: agents.id })
			.from(agents)
			.where(and(eq(agents.id, input.agentId), eq(agents.organizationId, org.id)))
			.limit(1)
		if (!row) {
			throw new OperationError('NOT_FOUND', 'Agent not found.')
		}
		if (!ctx.readMcpConnections) {
			throw new OperationError('BAD_REQUEST', 'Agent runner is not configured.')
		}

		const { servers } = await ctx.readMcpConnections({
			orgId: org.id,
			agentId: row.agentId,
			userId: ctx.principal.user.id,
		})

		return {
			// The sign-in URL never leaves the member's own socket: a caller learns that sign-in is
			// needed, never where to authorize a third-party account on the member's behalf.
			servers: servers.map(({ name, url, state, error }) => ({
				name,
				url,
				state,
				needsSignIn: state === 'authenticating',
				error,
			})),
		}
	},
})
