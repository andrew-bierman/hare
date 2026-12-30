// Core operations for per-agent MCP server static header secrets. Plaintext is encrypted at rest
// with AES-256-GCM bound to the org/agent/server and is never returned by any operation.
import { type Db, setMcpServerSecret } from '@hare/data'
import { agentMcpServerSecrets, agents } from '@hare/data/schema'
import { encryptMcpHeaderSecret, mcpHeaderSecretAad } from '@hare/kit'
import { and, eq } from 'drizzle-orm'
import * as z from 'zod'
import { defineOperation, OperationError } from './operation'
import { AGENT_ADMIN_ROLES, AgentIdInput } from './schemas'

export const McpServerSecretStatusOutput = z.object({
	configured: z.boolean(),
	headerName: z.string().nullable(),
	updatedAt: z.string().nullable(),
})

export const McpServerSecretTargetInput = AgentIdInput.extend({
	serverName: z.string().min(1),
})

export const SetMcpServerSecretBody = z.object({
	headerName: z
		.string()
		.min(1)
		.max(256)
		.regex(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/, 'Invalid HTTP header name.'),
	/** Plaintext header value; encrypted before storage and never returned. */
	secret: z
		.string()
		.min(1)
		.refine((value) => !/[\r\n]/.test(value), 'Header secret must not contain newlines.'),
})

export const SetMcpServerSecretInput = McpServerSecretTargetInput.extend(
	SetMcpServerSecretBody.shape,
)

async function requireAgentInOrg(options: { db: Db; agentId: string; organizationId: string }) {
	const [agent] = await options.db
		.select({ id: agents.id, organizationId: agents.organizationId })
		.from(agents)
		.where(and(eq(agents.id, options.agentId), eq(agents.organizationId, options.organizationId)))
		.limit(1)
	if (!agent) throw new OperationError('NOT_FOUND', 'Agent not found.')
	return agent
}

function toOutput(status: {
	configured: boolean
	headerName: string | null
	updatedAt: Date | null
}): z.infer<typeof McpServerSecretStatusOutput> {
	return {
		configured: status.configured,
		headerName: status.headerName,
		updatedAt: status.updatedAt ? status.updatedAt.toISOString() : null,
	}
}

export const getMcpServerSecretStatusOp = defineOperation({
	name: 'getMcpServerSecretStatus',
	summary: "Get an agent MCP server's header-secret status (never returns the secret)",
	permission: { kind: 'org' },
	mutates: false,
	http: {
		method: 'GET',
		path: '/orgs/:orgId/agents/:agentId/mcp-servers/:serverName/secret',
	},
	input: McpServerSecretTargetInput,
	output: McpServerSecretStatusOutput,
	run: async (ctx, input) => {
		const orgId = ctx.org?.id
		if (!orgId) throw new OperationError('FORBIDDEN', 'Organization required.')
		const [row] = await ctx.db
			.select({
				agentId: agents.id,
				headerName: agentMcpServerSecrets.headerName,
				updatedAt: agentMcpServerSecrets.updatedAt,
			})
			.from(agents)
			.leftJoin(
				agentMcpServerSecrets,
				and(
					eq(agentMcpServerSecrets.agentId, agents.id),
					eq(agentMcpServerSecrets.serverName, input.serverName),
				),
			)
			.where(and(eq(agents.id, input.agentId), eq(agents.organizationId, orgId)))
			.limit(1)
		if (!row) throw new OperationError('NOT_FOUND', 'Agent not found.')
		return toOutput(
			row.headerName === null
				? { configured: false, headerName: null, updatedAt: null }
				: { configured: true, headerName: row.headerName, updatedAt: row.updatedAt },
		)
	},
})

export const setMcpServerSecretOp = defineOperation({
	name: 'setMcpServerSecret',
	summary: "Set or rotate an agent MCP server's static header secret",
	permission: { kind: 'org', roles: [...AGENT_ADMIN_ROLES] },
	mutates: true,
	http: {
		method: 'PUT',
		path: '/orgs/:orgId/agents/:agentId/mcp-servers/:serverName/secret',
	},
	input: SetMcpServerSecretInput,
	output: McpServerSecretStatusOutput,
	run: async (ctx, input) => {
		const orgId = ctx.org?.id
		if (!orgId) throw new OperationError('FORBIDDEN', 'Organization required.')
		const kek = ctx.mcpSecretKek?.trim() || ctx.webhookKek?.trim()
		if (!kek) {
			throw new OperationError(
				'BAD_REQUEST',
				'MCP header secrets are not configured on this deployment (missing MCP_SECRET_KEK or WEBHOOK_KEK).',
			)
		}
		const aad = mcpHeaderSecretAad({
			organizationId: orgId,
			agentId: input.agentId,
			serverName: input.serverName,
		})
		const [agentResult, encryptedResult] = await Promise.allSettled([
			requireAgentInOrg({ db: ctx.db, agentId: input.agentId, organizationId: orgId }),
			encryptMcpHeaderSecret({
				kek,
				plaintext: input.secret,
				aad,
			}),
		])
		if (agentResult.status === 'rejected') throw agentResult.reason
		if (encryptedResult.status === 'rejected') throw encryptedResult.reason
		const { ciphertext, iv } = encryptedResult.value
		const now = new Date(ctx.now?.() ?? Date.now())
		const status = await setMcpServerSecret(ctx.db, {
			agentId: input.agentId,
			serverName: input.serverName,
			organizationId: orgId,
			headerName: input.headerName,
			ciphertext,
			iv,
			now,
		})
		return toOutput(status)
	},
})

export const clearMcpServerSecretOp = defineOperation({
	name: 'clearMcpServerSecret',
	summary: "Clear an agent MCP server's stored header secret",
	permission: { kind: 'org', roles: [...AGENT_ADMIN_ROLES] },
	mutates: true,
	http: {
		method: 'DELETE',
		path: '/orgs/:orgId/agents/:agentId/mcp-servers/:serverName/secret',
	},
	input: McpServerSecretTargetInput,
	output: McpServerSecretStatusOutput,
	run: async (ctx, input) => {
		const orgId = ctx.org?.id
		if (!orgId) throw new OperationError('FORBIDDEN', 'Organization required.')
		const [foundAgents] = await ctx.db.batch([
			ctx.db
				.select({ id: agents.id })
				.from(agents)
				.where(and(eq(agents.id, input.agentId), eq(agents.organizationId, orgId)))
				.limit(1),
			ctx.db
				.delete(agentMcpServerSecrets)
				.where(
					and(
						eq(agentMcpServerSecrets.agentId, input.agentId),
						eq(agentMcpServerSecrets.serverName, input.serverName),
						eq(agentMcpServerSecrets.organizationId, orgId),
					),
				),
		])
		if (!foundAgents[0]) throw new OperationError('NOT_FOUND', 'Agent not found.')
		return { configured: false, headerName: null, updatedAt: null }
	},
})
