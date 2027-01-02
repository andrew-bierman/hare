// Data access helpers for per-agent inbound webhook endpoints and replay protection.
import { and, eq, lt } from 'drizzle-orm'
import type { Db } from './index'
import {
	agentWebhookEndpoints,
	webhookDeliveries,
	type webhookDeliveryStatuses,
	type webhookRejectionReasons,
} from './schema'

export type WebhookDeliveryStatus = (typeof webhookDeliveryStatuses)[number]
export type WebhookRejectionReason = (typeof webhookRejectionReasons)[number]

/** Returns the webhook endpoint configured for `agentId`, or null if none exists. */
export async function getWebhookEndpoint(db: Db, agentId: string) {
	const [row] = await db
		.select()
		.from(agentWebhookEndpoints)
		.where(eq(agentWebhookEndpoints.agentId, agentId))
		.limit(1)
	return row ?? null
}

/** Looks up a webhook endpoint ensuring both `endpointId` and `agentId` match. */
export async function getWebhookEndpointById(
	db: Db,
	options: { agentId: string; endpointId: string },
) {
	const [row] = await db
		.select()
		.from(agentWebhookEndpoints)
		.where(
			and(
				eq(agentWebhookEndpoints.id, options.endpointId),
				eq(agentWebhookEndpoints.agentId, options.agentId),
			),
		)
		.limit(1)
	return row ?? null
}

/** Returns whether `(endpointId, webhookId)` has already been recorded for replay protection. */
export async function hasWebhookDelivery(
	db: Db,
	options: { endpointId: string; webhookId: string },
): Promise<boolean> {
	const [row] = await db
		.select({ webhookId: webhookDeliveries.webhookId })
		.from(webhookDeliveries)
		.where(
			and(
				eq(webhookDeliveries.endpointId, options.endpointId),
				eq(webhookDeliveries.webhookId, options.webhookId),
			),
		)
		.limit(1)
	return row !== undefined
}

/**
 * Records a delivery id for replay protection. Returns `true` if newly recorded,
 * or `false` if `(endpointId, webhookId)` was already seen (duplicate/replay).
 */
export async function recordWebhookDelivery(
	db: Db,
	options: { endpointId: string; webhookId: string; receivedAt?: Date },
): Promise<boolean> {
	const result = await db
		.insert(webhookDeliveries)
		.values({
			endpointId: options.endpointId,
			webhookId: options.webhookId,
			receivedAt: options.receivedAt ?? new Date(),
		})
		.onConflictDoNothing()
	// D1 returns meta.changes === 1 when inserted, 0 when conflict was ignored.
	const changes = (result as { meta?: { changes?: number } }).meta?.changes
	return changes === 1
}

/**
 * Updates an endpoint's last delivery status and timestamp (never modifies the secret). A rejection also
 * stores its reason and time, which later deliveries of another status leave in place.
 */
export async function updateWebhookEndpointStatus(
	db: Db,
	options: { endpointId: string; receivedAt?: Date } & (
		| { status: Exclude<WebhookDeliveryStatus, 'rejected'> }
		| { status: 'rejected'; reason: WebhookRejectionReason }
	),
) {
	const receivedAt = options.receivedAt ?? new Date()
	await db
		.update(agentWebhookEndpoints)
		.set({
			lastStatus: options.status,
			lastReceivedAt: receivedAt,
			...(options.status === 'rejected' && {
				lastRejectedAt: receivedAt,
				lastRejectionReason: options.reason,
			}),
		})
		.where(eq(agentWebhookEndpoints.id, options.endpointId))
}

/** Deletes replay records older than `olderThan`. Returns the number of deleted rows when reported. */
export async function pruneWebhookDeliveries(db: Db, olderThan: Date): Promise<number> {
	const result = await db
		.delete(webhookDeliveries)
		.where(lt(webhookDeliveries.receivedAt, olderThan))
	return (result as { meta?: { changes?: number } }).meta?.changes ?? 0
}
