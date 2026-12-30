// Core operations for per-agent MCP server static header secrets. Plaintext is encrypted at rest
// with AES-256-GCM bound to the org/agent/server and is never returned by any operation.
import {
	clearMcpServerSecret,
	type Db,
	getMcpServerSecretStatus,
	setMcpServerSecret,
} from '@hare/data'
import { agents } from '@hare/data/schema'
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
		const [, status] = await Promise.all([
			requireAgentInOrg({ db: ctx.db, agentId: input.agentId, organizationId: orgId }),
			getMcpServerSecretStatus(ctx.db, {
				agentId: input.agentId,
				serverName: input.serverName,
			}),
		])
		return toOutput(status)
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
		await requireAgentInOrg({ db: ctx.db, agentId: input.agentId, organizationId: orgId })
		await clearMcpServerSecret(ctx.db, {
			agentId: input.agentId,
			serverName: input.serverName,
		})
		return { configured: false, headerName: null, updatedAt: null }
	},
})
