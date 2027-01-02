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
	type AgentAccessRow,
	agentRefusal,
	type AgentTurnRow,
	catalogEfforts,
	catalogFetchedAt,
	isAgentMember,
	loadAgentAccess,
	loadAgentTurn,
	loadSubAgentSummaries,
	memberRoleForOrg,
	type SubAgentSummary,
} from './agents'
export {
	compareModelsNewestFirst,
	ensureFreshCatalog,
	type ModelKind,
	offeredModels,
	offeredModelsByKind,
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
	spendTimeZone,
	type SpendGateDecision,
	spendGate,
	suspend,
} from './ledger'
export {
	addOrgProviderKey,
	byokKeyAad,
	ByokKeyError,
	deleteOrgProviderKey,
	getOrgProviderKey,
	getOrgProviderKeyForRequest,
	getOrgProviderKeysForRequest,
	listOrgProviderKeys,
	type ByokKeyResolution,
	type ByokKeyTestResult,
	type ByokKeyUnderTest,
	type ByokKeyVerdict,
	type OrgProviderKeyMetadata,
	resolveByokKey,
	revokeOrgProviderKey,
	rotateOrgProviderKey,
	testOrgProviderKey,
} from './org-provider-keys'
export {
	clearMcpServerSecret,
	getMcpServerSecret,
	getMcpServerSecrets,
	getMcpServerSecretStatus,
	type McpServerSecretRecord,
	type McpServerSecretStatus,
	setMcpServerSecret,
} from './mcp-secrets'
export {
	accountIdsUsedByOthers,
	claimAccountDeletion,
	completeAccountDeletion,
	deferAccountDeletion,
	dueAccountDeletions,
	failedAccountDeletions,
	isAccountClosing,
	isEmailClosing,
	isOrganizationClosing,
	lookingForDeletion,
	keepPendingAccess,
	MAX_DELETION_ATTEMPTS,
	noteDeletionStep,
	pendingAccess,
	postponeAccountDeletion,
	recordAccountDeletion,
} from './account-deletions'
export {
	type AgentInstance,
	claimAgentInstance,
	listedInstances,
	listForDestruction,
	listMemberThreads,
	orphanedInstances,
	organizationThreads,
	unlistInstances,
	userThreads,
} from './instances'
export { deliverPushNotification, notifyUser, type PushDeliveryResult } from './push'
export {
	agentSkills,
	contentReportReasons,
	contentReports,
	contentReportStatuses,
	DEFAULT_MARKUP_BPS,
	skillAuthors,
	skillStatuses,
} from './schema'
export {
	type AgentSkillRow,
	archiveAgentSkill,
	archiveStaleAgentSkills,
	getAgentSkill,
	listAgentSkills,
	saveAgentSkill,
	SkillLimitError,
	SkillValidationError,
	touchAgentSkillUsed,
} from './skills'
export {
	RUN_STALE_MS,
	type RunToolCount,
	startAgentRun,
	tidyAgentRuns,
	updateAgentRun,
} from './runs'
export {
	getWebhookEndpoint,
	getWebhookEndpointById,
	hasWebhookDelivery,
	pruneWebhookDeliveries,
	recordWebhookDelivery,
	updateWebhookEndpointStatus,
	type WebhookDeliveryStatus,
	type WebhookRejectionReason,
} from './webhooks'
export { describeError, isTransientDbError, retryTransient } from './transient'
