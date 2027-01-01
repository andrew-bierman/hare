// Single registry of every @hare/core operation. Surfaces (HTTP/OpenAPI, MCP, CLI, SDK) read
// from here so new operations stay visible across all of them.
import { getActivityOp } from './activity'
import {
	createAgentOp,
	deleteAgentOp,
	duplicateAgentOp,
	listAgentsOp,
	listArchivedAgentsOp,
	newAgentOptionsOp,
	setAgentArchivedOp,
	setAgentPausedOp,
} from './agents'
import {
	addOrgProviderKeyOp,
	checkProviderConnectionOp,
	deleteOrgProviderKeyOp,
	listOrgProviderKeysOp,
	listOrgProviderModelsOp,
	rotateOrgProviderKeyOp,
	testOrgProviderKeyOp,
} from './byok'
import { exportAgentOp, importAgentOp, previewImportOp } from './export-import'
import { deleteAgentFileOp, listAgentFilesOp, uploadAgentFileOp } from './files'
import { getMcpConnectionsOp } from './mcp'
import { listMcpCatalogOp } from './mcp-catalog'
import {
	clearMcpServerSecretOp,
	getMcpServerSecretStatusOp,
	setMcpServerSecretOp,
} from './mcp-secrets'
import {
	acceptInviteOp,
	changeMemberRoleOp,
	createInviteLinkOp,
	inviteByEmailOp,
	leaveOrganizationOp,
	listMembersAndInvitesOp,
	removeMemberOp,
	revokeInviteOp,
} from './members'
import { getEmailSignInSettingsOp, setEmailSignInOp } from './sign-in-settings'
import { createLiveSessionOp } from './live-session'
import {
	getNotificationPreferencesOp,
	listPushDevicesOp,
	registerPushDeviceOp,
	unregisterPushDeviceOp,
	updateNotificationPreferencesOp,
} from './notifications'
import { listLinkedAccountsOp, unlinkAccountOp } from './linked-accounts'
import { listConnectedAppsOp, revokeConnectedAppOp } from './oauth-clients'
import type { Operation } from './operation'
import { searchOpenApiOp } from './openapi-search'
import { getPushStatusOp, setPushPreferenceOp, subscribePushOp, unsubscribePushOp } from './push'
import { reportMessageOp } from './reports'
import { runAgentOp } from './runs'
import { deleteAccountOp } from './delete-account'
import { createConnectTokenOp, getLandingDataOp, getMeOp, getSignInConfigOp } from './session'
import {
	getAgentDefinitionOp,
	getAgentSettingsOp,
	getAgentSettingsSpecOp,
	saveAgentVersionOp,
} from './settings'
import { listAgentVersionsOp, restoreAgentVersionOp } from './versions'
import { archiveAgentSkillOp, listAgentSkillsOp, saveAgentSkillOp } from './skills'
import {
	getDailySpendOp,
	getUsageSummaryOp,
	grantCreditsOp,
	listAdminOrgsOp,
	listAdminReconcileRunsOp,
	listLedgerEntriesOp,
	setOrgCapsOp,
	setOrgSuspendedOp,
	setOrgTimezoneOp,
	setOrgVoiceOp,
} from './usage-admin'
import {
	createOrRotateWebhookEndpointOp,
	deleteWebhookEndpointOp,
	getWebhookEndpointOp,
	setWebhookEndpointEnabledOp,
} from './webhooks'
import {
	cancelWorkflowRunOp,
	decideWorkflowApprovalOp,
	getWorkflowRunOp,
	listWorkflowRunsOp,
	startWorkflowRunOp,
} from './workflows'

export const operations: readonly Operation[] = [
	// Session & public
	getMeOp,
	deleteAccountOp,
	createConnectTokenOp,
	createLiveSessionOp,
	listConnectedAppsOp,
	revokeConnectedAppOp,
	listLinkedAccountsOp,
	unlinkAccountOp,
	getLandingDataOp,
	getSignInConfigOp,
	searchOpenApiOp,
	// Agents
	listAgentsOp,
	listArchivedAgentsOp,
	newAgentOptionsOp,
	createAgentOp,
	duplicateAgentOp,
	setAgentPausedOp,
	setAgentArchivedOp,
	deleteAgentOp,
	runAgentOp,
	// Chat file attachments
	uploadAgentFileOp,
	listAgentFilesOp,
	deleteAgentFileOp,
	// Workflow runs
	startWorkflowRunOp,
	listWorkflowRunsOp,
	getWorkflowRunOp,
	cancelWorkflowRunOp,
	decideWorkflowApprovalOp,
	// MCP servers
	listMcpCatalogOp,
	getMcpConnectionsOp,
	getMcpServerSecretStatusOp,
	setMcpServerSecretOp,
	clearMcpServerSecretOp,
	// BYOK provider keys & gateways
	listOrgProviderKeysOp,
	addOrgProviderKeyOp,
	rotateOrgProviderKeyOp,
	testOrgProviderKeyOp,
	checkProviderConnectionOp,
	listOrgProviderModelsOp,
	deleteOrgProviderKeyOp,
	// Settings & versions
	getAgentSettingsOp,
	getAgentDefinitionOp,
	getAgentSettingsSpecOp,
	saveAgentVersionOp,
	listAgentVersionsOp,
	restoreAgentVersionOp,
	// Agent skills
	listAgentSkillsOp,
	saveAgentSkillOp,
	archiveAgentSkillOp,
	// Webhooks
	getWebhookEndpointOp,
	createOrRotateWebhookEndpointOp,
	setWebhookEndpointEnabledOp,
	deleteWebhookEndpointOp,
	// Export / import
	exportAgentOp,
	previewImportOp,
	importAgentOp,
	// Members & invites
	listMembersAndInvitesOp,
	changeMemberRoleOp,
	removeMemberOp,
	leaveOrganizationOp,
	createInviteLinkOp,
	inviteByEmailOp,
	revokeInviteOp,
	acceptInviteOp,
	// Activity
	getActivityOp,
	// Usage & platform admin
	getUsageSummaryOp,
	setOrgTimezoneOp,
	getDailySpendOp,
	listLedgerEntriesOp,
	listAdminOrgsOp,
	listAdminReconcileRunsOp,
	grantCreditsOp,
	setOrgCapsOp,
	setOrgSuspendedOp,
	setOrgVoiceOp,
	getEmailSignInSettingsOp,
	setEmailSignInOp,
	// APNs devices & notification preferences
	listPushDevicesOp,
	registerPushDeviceOp,
	unregisterPushDeviceOp,
	getNotificationPreferencesOp,
	updateNotificationPreferencesOp,
	// Web Push
	getPushStatusOp,
	subscribePushOp,
	unsubscribePushOp,
	setPushPreferenceOp,
	// Moderation
	reportMessageOp,
]
