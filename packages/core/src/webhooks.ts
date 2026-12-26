// Core operations for managing per-agent Standard Webhooks inbound endpoints.
import { getWebhookEndpoint } from '@hare/data'
import { agents, agentWebhookEndpoints } from '@hare/data/schema'
import { encryptWebhookSecret, generateWebhookSecret, webhookSecretAad } from '@hare/kit'
import { and, eq } from 'drizzle-orm'
import * as z from 'zod'
import { defineOperation, OperationError } from './operation'
import { AGENT_ADMIN_ROLES, AgentIdInput } from './schemas'

export const WebhookDeliveryStatusSchema = z.enum(['accepted', 'duplicate', 'rejected'])

export const WebhookEndpointOutput = z.object({
	configured: z.boolean(),
	endpointId: z.string().nullable(),
	url: z.string().nullable(),
	enabled: z.boolean(),
	targetUserId: z.string().nullable(),
	createdAt: z.string().nullable(),
	updatedAt: z.string().nullable(),
	lastReceivedAt: z.string().nullable(),
	lastStatus: WebhookDeliveryStatusSchema.nullable(),
})

export const WebhookEndpointCreatedOutput = WebhookEndpointOutput.extend({
	/** Returned exactly once on creation or secret rotation; never logged or stored in plaintext. */
	secret: z.string(),
})

export const SetWebhookEnabledBody = z.object({
	enabled: z.boolean(),
})

export const SetWebhookEnabledInput = AgentIdInput.extend({
	enabled: z.boolean(),
})

export const DeleteWebhookOutput = z.object({
	deleted: z.boolean(),
})

/** Builds the public Standard Webhooks URL for an agent endpoint. */
export function webhookEndpointUrl(options: {
	baseUrl?: string
	agentId: string
	endpointId: string
}): string {
	const path = `/hooks/agents/${encodeURIComponent(options.agentId)}/${encodeURIComponent(options.endpointId)}`
	const base = options.baseUrl?.trim().replace(/\/+$/, '')
	return base ? `${base}${path}` : path
}

async function requireAgentInOrg(options: {
	db: Parameters<typeof getWebhookEndpoint>[0]
	agentId: string
	organizationId: string
}) {
	const [agent] = await options.db
		.select({ id: agents.id, organizationId: agents.organizationId })
		.from(agents)
		.where(and(eq(agents.id, options.agentId), eq(agents.organizationId, options.organizationId)))
		.limit(1)
	if (!agent) throw new OperationError('NOT_FOUND', 'Agent not found.')
	return agent
}

function toOutput(
	row: Awaited<ReturnType<typeof getWebhookEndpoint>>,
	baseUrl?: string,
): z.infer<typeof WebhookEndpointOutput> {
	if (!row) {
		return {
			configured: false,
			endpointId: null,
			url: null,
			enabled: false,
			targetUserId: null,
			createdAt: null,
			updatedAt: null,
			lastReceivedAt: null,
			lastStatus: null,
		}
	}
	return {
		configured: true,
		endpointId: row.id,
		url: webhookEndpointUrl({ baseUrl, agentId: row.agentId, endpointId: row.id }),
		enabled: row.enabled,
		targetUserId: row.targetUserId,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
		lastReceivedAt: row.lastReceivedAt ? row.lastReceivedAt.toISOString() : null,
		lastStatus: row.lastStatus ?? null,
	}
}

export const getWebhookEndpointOp = defineOperation({
	name: 'getWebhookEndpoint',
	summary: "Get an agent's inbound webhook endpoint status (never returns the secret)",
	permission: { kind: 'org' },
	mutates: false,
	http: { method: 'GET', path: '/orgs/:orgId/agents/:agentId/webhook' },
	input: AgentIdInput,
	output: WebhookEndpointOutput,
	run: async (ctx, input) => {
		const orgId = ctx.org?.id
		if (!orgId) throw new OperationError('FORBIDDEN', 'Organization required.')
		await requireAgentInOrg({ db: ctx.db, agentId: input.agentId, organizationId: orgId })
		const row = await getWebhookEndpoint(ctx.db, input.agentId)
		return toOutput(row, ctx.webhookBaseUrl)
	},
})

export const createOrRotateWebhookEndpointOp = defineOperation({
	name: 'createOrRotateWebhookEndpoint',
	summary: "Create an agent's inbound webhook endpoint or rotate its signing secret",
	permission: { kind: 'org', roles: [...AGENT_ADMIN_ROLES] },
	mutates: true,
	http: { method: 'POST', path: '/orgs/:orgId/agents/:agentId/webhook' },
	input: AgentIdInput,
	output: WebhookEndpointCreatedOutput,
	run: async (ctx, input) => {
		const orgId = ctx.org?.id
		if (!orgId) throw new OperationError('FORBIDDEN', 'Organization required.')
		const kek = ctx.webhookKek?.trim()
		if (!kek) {
			throw new OperationError(
				'BAD_REQUEST',
				'Inbound webhooks are not configured on this deployment (missing WEBHOOK_KEK).',
			)
		}
		await requireAgentInOrg({ db: ctx.db, agentId: input.agentId, organizationId: orgId })

		const existing = await getWebhookEndpoint(ctx.db, input.agentId)
		const endpointId = existing?.id ?? crypto.randomUUID()
		const secret = generateWebhookSecret()
		const aad = webhookSecretAad({
			organizationId: orgId,
			agentId: input.agentId,
			endpointId,
		})
		const { ciphertext, iv } = await encryptWebhookSecret({ kek, plaintext: secret, aad })
		const now = new Date(ctx.now?.() ?? Date.now())

		if (existing) {
			// Deleted since it was read: there is no endpoint left to verify the new secret.
			const rotated = await ctx.db
				.update(agentWebhookEndpoints)
				.set({
					secretCiphertext: ciphertext,
					secretIv: iv,
					updatedAt: now,
				})
				.where(
					and(
						eq(agentWebhookEndpoints.id, endpointId),
						eq(agentWebhookEndpoints.organizationId, orgId),
					),
				)
				.returning({ id: agentWebhookEndpoints.id })
			if (rotated.length === 0) {
				throw new OperationError(
					'CONFLICT',
					'Someone else deleted this endpoint at the same time. Reload, then create it again.',
				)
			}
		} else {
			// One endpoint per agent: a concurrent create that lost must not hand out a secret nothing verifies.
			const [created] = await ctx.db
				.insert(agentWebhookEndpoints)
				.values({
					id: endpointId,
					agentId: input.agentId,
					organizationId: orgId,
					targetUserId: ctx.principal.user.id,
					secretCiphertext: ciphertext,
					secretIv: iv,
					enabled: true,
					createdBy: ctx.principal.user.id,
					createdAt: now,
					updatedAt: now,
				})
				.onConflictDoNothing({ target: agentWebhookEndpoints.agentId })
				.returning({ id: agentWebhookEndpoints.id })
			if (!created) {
				throw new OperationError(
					'CONFLICT',
					'Someone else created this endpoint at the same time. Reload, or rotate its secret.',
				)
			}
		}

		const row = await getWebhookEndpoint(ctx.db, input.agentId)
		return { ...toOutput(row, ctx.webhookBaseUrl), secret }
	},
})

export const setWebhookEndpointEnabledOp = defineOperation({
	name: 'setWebhookEndpointEnabled',
	summary: "Enable or disable an agent's inbound webhook endpoint",
	permission: { kind: 'org', roles: [...AGENT_ADMIN_ROLES] },
	mutates: true,
	http: { method: 'PATCH', path: '/orgs/:orgId/agents/:agentId/webhook' },
	input: SetWebhookEnabledInput,
	output: WebhookEndpointOutput,
	run: async (ctx, input) => {
		const orgId = ctx.org?.id
		if (!orgId) throw new OperationError('FORBIDDEN', 'Organization required.')
		await requireAgentInOrg({ db: ctx.db, agentId: input.agentId, organizationId: orgId })
		const existing = await getWebhookEndpoint(ctx.db, input.agentId)
		if (!existing) throw new OperationError('NOT_FOUND', 'Webhook endpoint not found.')

		await ctx.db
			.update(agentWebhookEndpoints)
			.set({ enabled: input.enabled, updatedAt: new Date(ctx.now?.() ?? Date.now()) })
			.where(
				and(
					eq(agentWebhookEndpoints.id, existing.id),
					eq(agentWebhookEndpoints.organizationId, orgId),
				),
			)
		const row = await getWebhookEndpoint(ctx.db, input.agentId)
		return toOutput(row, ctx.webhookBaseUrl)
	},
})

export const deleteWebhookEndpointOp = defineOperation({
	name: 'deleteWebhookEndpoint',
	summary: "Delete an agent's inbound webhook endpoint and its replay history",
	permission: { kind: 'org', roles: [...AGENT_ADMIN_ROLES] },
	mutates: true,
	http: { method: 'DELETE', path: '/orgs/:orgId/agents/:agentId/webhook' },
	input: AgentIdInput,
	output: DeleteWebhookOutput,
	run: async (ctx, input) => {
		const orgId = ctx.org?.id
		if (!orgId) throw new OperationError('FORBIDDEN', 'Organization required.')
		await requireAgentInOrg({ db: ctx.db, agentId: input.agentId, organizationId: orgId })
		const existing = await getWebhookEndpoint(ctx.db, input.agentId)
		if (!existing) return { deleted: false }

		await ctx.db
			.delete(agentWebhookEndpoints)
			.where(
				and(
					eq(agentWebhookEndpoints.id, existing.id),
					eq(agentWebhookEndpoints.organizationId, orgId),
				),
			)
		return { deleted: true }
	},
})
