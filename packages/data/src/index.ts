// @hare/data: the Drizzle schema and the D1 client for the hare database.
// Tables: `@hare/data/schema` (hare's own) and `@hare/data/auth-schema` (Better Auth, generated).
import { drizzle } from 'drizzle-orm/d1'
import * as authSchema from './auth-schema'
import * as appSchema from './schema'

export const schema = { ...authSchema, ...appSchema }

/** A Drizzle client over the `DB` binding. */
export function createDb(d1: D1Database) {
	return drizzle(d1, { schema })
}

export type Db = ReturnType<typeof createDb>

export {
	type AgentTurnRow,
	catalogEfforts,
	catalogFetchedAt,
	loadAgentTurn,
	loadSubAgentSummaries,
	memberRoleForOrg,
	type SubAgentSummary,
} from './agents'
export {
	ensureFreshCatalog,
	type ModelKind,
	offeredModels,
	refreshCatalog,
	toMicroUsd,
	validateVoiceConfig,
} from './catalog'
export {
	adjust,
	catalogPrices,
	charge,
	evaluateSpendGate,
	grant,
	type Meter,
	markupBps,
	type ReconcileResult,
	type Refusal,
	type RefusalCode,
	reconcile,
	setCaps,
	setOrgTimezone,
	setVoice,
	type SpendGateDecision,
	spendGate,
	suspend,
} from './ledger'
export {
	clearMcpServerSecret,
	getMcpServerSecret,
	getMcpServerSecretStatus,
	type McpServerSecretRecord,
	type McpServerSecretStatus,
	setMcpServerSecret,
} from './mcp-secrets'
export { deliverPushNotification, notifyUser, type PushDeliveryResult } from './push'
export { DEFAULT_MARKUP_BPS } from './schema'
export {
	getWebhookEndpoint,
	getWebhookEndpointById,
	pruneWebhookDeliveries,
	recordWebhookDelivery,
	updateWebhookEndpointStatus,
	type WebhookDeliveryStatus,
} from './webhooks'
