import Foundation

/// Opens the system web sign-in at `url` and returns the callback URL with the given scheme. The app
/// passes SwiftUI's `WebAuthenticationSession` (`ASWebAuthenticationSession`); tests pass a fake.
public typealias WebAuthenticate = @Sendable (_ url: URL, _ callbackScheme: String) async throws -> URL

/// What the app needs from hare: sign-in, then the S0 contract (`/api/v1`).
public protocol HareClient: Sendable {
	/// Whether a stored sign-in exists (tokens in the Keychain).
	func hasSession() async -> Bool
	/// Registers a callback invoked when the client clears an invalid/expired session.
	func setSessionInvalidatedHandler(_ handler: (@Sendable () -> Void)?) async
	func signIn(using authenticate: WebAuthenticate) async throws
	/// Verifies a native Apple credential with hare-web and exchanges it for API tokens.
	func signInWithApple(_ credential: AppleSignInCredential) async throws
	func signOut() async
	/// Permanently deletes the signed-in account (`DELETE /api/v1/me`) and clears the local sign-in.
	/// Returns whether the person has to remove Hare from their Apple Account themselves.
	func deleteAccount() async throws -> Bool
	/// OAuth client consents granted by the signed-in user (`GET /api/v1/me/connected-apps`).
	func connectedApps() async throws -> [ConnectedOAuthApp]
	/// Revokes a connected OAuth application (`DELETE /api/v1/me/connected-apps/{consentId}`).
	func revokeConnectedApp(consentId: String) async throws -> RevokedConnectedOAuthAppResponse
	/// Sign-in methods linked to the signed-in user (`GET /api/v1/me/linked-accounts`).
	func linkedAccounts() async throws -> [LinkedAccount]
	/// Unlinks a sign-in method from the signed-in user (`DELETE /api/v1/me/linked-accounts/{accountId}`).
	func unlinkAccount(accountId: String) async throws -> UnlinkedAccountResponse
	func orgs() async throws -> [Org]
	/// The signed-in user (`GET /api/v1/me`), for the Account screen.
	func currentUser() async throws -> Me.User?
	// MARK: - APNs Push Devices & Notification Preferences
	/// The APNs devices registered to the signed-in user (`GET /api/v1/me/push-devices`).
	func pushDevices() async throws -> [PushDevice]
	/// Registers or refreshes an APNs device token for the signed-in user (`POST /api/v1/me/push-devices`).
	func registerPushDevice(token: String, platform: PushDevice.Platform) async throws -> PushDevice
	/// Removes an APNs device token owned by the signed-in user (`DELETE /api/v1/me/push-devices`).
	func unregisterPushDevice(token: String) async throws -> DeletePushDeviceResponse
	/// The signed-in user's notification preferences (`GET /api/v1/me/notification-preferences`).
	func notificationPreferences() async throws -> NotificationPreferences
	/// Updates the signed-in user's notification preferences (`PUT /api/v1/me/notification-preferences`).
	func updateNotificationPreferences(_ preferences: NotificationPreferences) async throws -> NotificationPreferences
	/// Updates selected notification preferences without resending untouched fields.
	func updateNotificationPreferences(_ update: NotificationPreferencesUpdate) async throws -> NotificationPreferences
	func agents(orgId: Org.ID) async throws -> [Agent]
	/// Templates, priced chat models, and BYOK chat models offered for creating a new agent.
	func agentOptions(orgId: Org.ID) async throws -> AgentOptions
	/// Creates an agent from an offered template (`POST /api/v1/orgs/{orgId}/agents`).
	func createAgent(
		orgId: Org.ID, templateId: String, name: String, modelId: String
	) async throws -> CreateAgentResponse
	/// Pauses or resumes an agent (`PUT /api/v1/orgs/{orgId}/agents/{agentId}/paused`).
	func setAgentPaused(
		orgId: Org.ID, agentId: Agent.ID, paused: Bool
	) async throws -> SetAgentPausedResponse
	/// The organization's archived agents (`GET /api/v1/orgs/{orgId}/agents/archived`).
	func archivedAgents(orgId: Org.ID) async throws -> [Agent]
	/// Archives or restores an agent (`PUT /api/v1/orgs/{orgId}/agents/{agentId}/archived`).
	func setAgentArchived(
		orgId: Org.ID, agentId: Agent.ID, archived: Bool
	) async throws -> SetAgentArchivedResponse
	/// Deletes an agent (`DELETE /api/v1/orgs/{orgId}/agents/{agentId}`).
	func deleteAgent(orgId: Org.ID, agentId: Agent.ID) async throws -> DeleteAgentResponse
	/// The agent's active `/slug` skills (`GET /api/v1/orgs/{orgId}/agents/{agentId}/skills`).
	func listAgentSkills(orgId: Org.ID, agentId: Agent.ID) async throws -> [AgentSkill]
	/// Creates or updates an agent skill (`PUT /api/v1/orgs/{orgId}/agents/{agentId}/skills/{slug}`).
	func saveAgentSkill(
		orgId: Org.ID, agentId: Agent.ID, slug: String, input: AgentSkillInput
	) async throws -> SaveAgentSkillResponse
	/// Archives an agent skill (`DELETE /api/v1/orgs/{orgId}/agents/{agentId}/skills/{slug}`).
	func deleteAgentSkill(
		orgId: Org.ID, agentId: Agent.ID, slug: String
	) async throws -> DeleteAgentSkillResponse

	// MARK: - Agent Export & Import

	/// Exports the agent's active definition as portable JSON (`GET .../agents/{agentId}/export`).
	func exportAgent(orgId: Org.ID, agentId: Agent.ID) async throws -> AgentExportResponse
	/// Previews an import against the live catalog (`POST .../agents/import/preview`).
	func previewImport(orgId: Org.ID, definition: JSONValue) async throws -> AgentImportPreviewResponse
	/// Imports an agent as a new agent in the org (`POST .../agents/import`).
	func importAgent(orgId: Org.ID, definition: JSONValue) async throws -> AgentImportResponse

	// MARK: - DAG Workflows & Approvals

	/// Lists the signed-in member's recent workflow runs on an agent (`GET .../workflow-runs`).
	func listWorkflowRuns(orgId: Org.ID, agentId: Agent.ID, limit: Int) async throws -> [WorkflowRunSummary]
	/// Fetches one workflow run with every step (`GET .../workflow-runs/{runId}`).
	func getWorkflowRun(orgId: Org.ID, agentId: Agent.ID, runId: String) async throws -> WorkflowRunDetail
	/// Starts one of the agent's saved workflows (`POST .../workflow-runs`).
	func startWorkflowRun(
		orgId: Org.ID, agentId: Agent.ID, workflow: String, input: String, idempotencyKey: String?
	) async throws -> WorkflowRunDetail
	/// Cancels an active workflow run (`POST .../workflow-runs/{runId}/cancel`).
	func cancelWorkflowRun(orgId: Org.ID, agentId: Agent.ID, runId: String) async throws -> WorkflowRunDetail
	/// Approves or rejects a workflow approval step (`POST .../workflow-runs/{runId}/approvals/{stepId}`).
	func decideWorkflowApproval(
		orgId: Org.ID, agentId: Agent.ID, runId: String, stepId: String, approved: Bool, reason: String?
	) async throws -> WorkflowRunDetail

	// MARK: - Agent Webhooks

	/// Reads the agent's inbound webhook endpoint and last delivery status (`GET .../webhook`).
	func getAgentWebhook(orgId: Org.ID, agentId: Agent.ID) async throws -> AgentWebhook
	/// Creates the inbound webhook or rotates its signing secret (`POST .../webhook`). The secret is shown once.
	func createOrRotateAgentWebhook(orgId: Org.ID, agentId: Agent.ID) async throws -> AgentWebhookCreated
	/// Enables or disables the inbound webhook endpoint (`PATCH .../webhook`).
	func setAgentWebhookEnabled(orgId: Org.ID, agentId: Agent.ID, enabled: Bool) async throws -> AgentWebhook
	/// Deletes the inbound webhook endpoint and its replay history (`DELETE .../webhook`).
	func deleteAgentWebhook(orgId: Org.ID, agentId: Agent.ID) async throws -> DeleteAgentWebhookResponse
	/// Live runs, recent outcomes and totals over the last `days` days (`GET /api/v1/orgs/{orgId}/activity`).
	func activity(orgId: Org.ID, days: Int) async throws -> Activity
	func connectToken(orgId: Org.ID, agentId: Agent.ID) async throws -> ConnectToken
	/// Opens the agent WebSocket for the signed-in member, with a fresh connect token.
	func openChat(orgId: Org.ID, agentId: Agent.ID) async throws -> any ChatSocket
	/// Opens a second socket to the same agent for a voice call, with its own fresh connect token.
	func openVoice(orgId: Org.ID, agentId: Agent.ID) async throws -> any VoiceSocket
	func catalog(_ kind: CatalogKind) async throws -> [CatalogModel]
	/// Browses free remote MCP servers from the Official MCP Registry and curated defaults (`GET /api/v1/mcp/catalog`).
	func mcpCatalog(query: String?, limit: Int) async throws -> McpCatalogResponse

	// MARK: - MCP Header Secrets

	/// Reads an agent MCP server's header-secret status (`GET .../mcp-servers/{serverName}/secret`).
	/// The response never includes the secret value.
	func getMcpServerSecretStatus(
		orgId: Org.ID, agentId: Agent.ID, serverName: String
	) async throws -> McpServerSecretStatus
	/// Sets or rotates an agent MCP server's static header secret (`PUT .../mcp-servers/{serverName}/secret`).
	func setMcpServerSecret(
		orgId: Org.ID, agentId: Agent.ID, serverName: String, input: McpServerSecretInput
	) async throws -> McpServerSecretStatus
	/// Clears an agent MCP server's stored header secret (`DELETE .../mcp-servers/{serverName}/secret`).
	func clearMcpServerSecret(
		orgId: Org.ID, agentId: Agent.ID, serverName: String
	) async throws -> McpServerSecretStatus

	/// The published definition JSON Schema (input) that the settings form is built from.
	func definitionSchema() async throws -> JSONValue
	func agentDefinition(orgId: Org.ID, agentId: Agent.ID) async throws -> AgentDefinitionResponse
	/// The settings screen as a json-render spec (J1), with the effective values as its state.
	func settingsSpec(orgId: Org.ID, agentId: Agent.ID) async throws -> SettingsSpecResponse
	/// Saves `definition` as the agent's new active version; the server validates it as web settings do.
	func saveVersion(orgId: Org.ID, agentId: Agent.ID, definition: JSONValue) async throws -> SaveVersionResponse
	/// Reports a message in a conversation for moderation review (`POST /api/v1/reports`).
	func reportMessage(
		conversationId: Agent.ID, messageId: String, reason: String, details: String?
	) async throws -> ReportMessageResponse
	/// Uploads a chat file attachment (`POST /api/v1/orgs/{orgId}/agents/{agentId}/files`).
	func uploadFile(
		orgId: Org.ID, agentId: Agent.ID, filename: String, mediaType: String, data: Data
	) async throws -> UploadedFile
	/// Downloads a file attachment (attaching Hare's Bearer token only for same-origin `/api/v1` URLs).
	func downloadFile(url: URL) async throws -> (data: Data, contentType: String?)

	// MARK: - Members & Invites

	func membersAndInvites(orgId: Org.ID) async throws -> MembersAndInvitesResponse
	func createInviteLink(orgId: Org.ID) async throws -> CreatedInviteResponse
	func revokeInvite(orgId: Org.ID, invitationId: String) async throws -> RevokedInviteResponse
	/// Accepts a pending invite link and joins its organization (`POST /api/v1/invites/{invitationId}/accept`).
	func acceptInvite(invitationId: String) async throws -> AcceptedInviteResponse
	/// Changes a member's org role (`PATCH /api/v1/orgs/{orgId}/members/{memberId}`).
	func changeMemberRole(orgId: Org.ID, memberId: String, role: OrgRole) async throws -> UpdatedMemberRoleResponse
	/// Removes a member from the org (`DELETE /api/v1/orgs/{orgId}/members/{memberId}`).
	func removeMember(orgId: Org.ID, memberId: String) async throws -> RemovedMemberResponse
	/// Leaves the org (`POST /api/v1/orgs/{orgId}/leave`).
	func leaveOrganization(orgId: Org.ID) async throws -> LeaveOrganizationResponse

	// MARK: - Usage & Ledger

	func usageSummary(orgId: Org.ID, detectedTimezone: String?) async throws -> UsageSummary
	func setOrgTimezone(orgId: Org.ID, timezone: String) async throws -> SetOrgTimezoneResponse
	func dailySpend(orgId: Org.ID, days: Int) async throws -> DailySpendResponse
	func ledgerEntries(orgId: Org.ID, page: Int, pageSize: Int) async throws -> LedgerEntriesResponse

	// MARK: - BYOK Provider Keys

	func providerKeys(orgId: Org.ID) async throws -> [OrgProviderKey]
	func addProviderKey(orgId: Org.ID, provider: String, input: OrgProviderKeyInput) async throws -> OrgProviderKey
	func rotateProviderKey(orgId: Org.ID, provider: String, input: OrgProviderKeyInput) async throws -> OrgProviderKey
	func testProviderKey(orgId: Org.ID, provider: String) async throws -> TestOrgProviderKeyResult
	func checkProviderConnection(
		orgId: Org.ID, provider: String, input: OrgProviderKeyInput
	) async throws -> TestOrgProviderKeyResult
	func providerModels(orgId: Org.ID, provider: String) async throws -> OrgProviderModelsResponse
	func deleteProviderKey(orgId: Org.ID, provider: String) async throws -> DeleteOrgProviderKeyResponse

	// MARK: - Platform Admin

	func isPlatformAdmin() async throws -> Bool
	func adminOrgs() async throws -> [AdminOrg]
	func adminReconcileRuns() async throws -> [AdminReconcileRun]
	func grantOrgCredits(orgId: Org.ID, amountUsd: String, ref: String?) async throws -> GrantCreditsResponse
	func setOrgCaps(orgId: Org.ID, dailyCapUsd: String?, markupBps: Int) async throws -> SetOrgCapsResponse
	func setOrgSuspended(orgId: Org.ID, suspended: Bool) async throws -> SetOrgSuspendedResponse
	func setOrgVoice(orgId: Org.ID, enabled: Bool) async throws -> SetOrgVoiceResponse
}

extension HareClient {
	public func setSessionInvalidatedHandler(_ handler: (@Sendable () -> Void)?) async {}
	public func currentUser() async throws -> Me.User? { nil }
	public func deleteAccount() async throws -> Bool { throw URLError(.unsupportedURL) }
	public func pushDevices() async throws -> [PushDevice] { throw URLError(.unsupportedURL) }
	public func registerPushDevice(
		token: String, platform: PushDevice.Platform
	) async throws -> PushDevice { throw URLError(.unsupportedURL) }
	public func unregisterPushDevice(token: String) async throws -> DeletePushDeviceResponse {
		throw URLError(.unsupportedURL)
	}
	public func notificationPreferences() async throws -> NotificationPreferences {
		throw URLError(.unsupportedURL)
	}
	public func updateNotificationPreferences(
		_ preferences: NotificationPreferences
	) async throws -> NotificationPreferences { throw URLError(.unsupportedURL) }
	public func updateNotificationPreferences(
		_ update: NotificationPreferencesUpdate
	) async throws -> NotificationPreferences { throw URLError(.unsupportedURL) }
	public func listPushDevices() async throws -> [PushDevice] { try await pushDevices() }
	public func deletePushDevice(token: String) async throws -> DeletePushDeviceResponse {
		try await unregisterPushDevice(token: token)
	}
	public func removePushDevice(token: String) async throws -> DeletePushDeviceResponse {
		try await unregisterPushDevice(token: token)
	}
	public func registerDevice(
		token: String, platform: PushDevice.Platform
	) async throws -> PushDevice { try await registerPushDevice(token: token, platform: platform) }
	public func unregisterDevice(token: String) async throws -> DeletePushDeviceResponse {
		try await unregisterPushDevice(token: token)
	}
	public func getNotificationPreferences() async throws -> NotificationPreferences {
		try await notificationPreferences()
	}
	public func listNotificationPreferences() async throws -> NotificationPreferences {
		try await notificationPreferences()
	}
	public func setNotificationPreferences(
		_ preferences: NotificationPreferences
	) async throws -> NotificationPreferences { try await updateNotificationPreferences(preferences) }
	public func registerPushDevice(_ request: RegisterPushDeviceRequest) async throws -> PushDevice {
		try await registerPushDevice(token: request.token, platform: request.platform)
	}
	public func connectedApps() async throws -> [ConnectedOAuthApp] {
		throw URLError(.unsupportedURL)
	}
	public func revokeConnectedApp(consentId: String) async throws -> RevokedConnectedOAuthAppResponse {
		throw URLError(.unsupportedURL)
	}
	public func linkedAccounts() async throws -> [LinkedAccount] {
		throw URLError(.unsupportedURL)
	}
	public func unlinkAccount(accountId: String) async throws -> UnlinkedAccountResponse {
		throw URLError(.unsupportedURL)
	}
	public func agentOptions(orgId: Org.ID) async throws -> AgentOptions {
		throw URLError(.unsupportedURL)
	}
	public func createAgent(
		orgId: Org.ID, templateId: String, name: String, modelId: String
	) async throws -> CreateAgentResponse {
		throw URLError(.unsupportedURL)
	}
	public func setAgentPaused(
		orgId: Org.ID, agentId: Agent.ID, paused: Bool
	) async throws -> SetAgentPausedResponse {
		throw URLError(.unsupportedURL)
	}
	public func archivedAgents(orgId: Org.ID) async throws -> [Agent] {
		throw URLError(.unsupportedURL)
	}
	public func setAgentArchived(
		orgId: Org.ID, agentId: Agent.ID, archived: Bool
	) async throws -> SetAgentArchivedResponse {
		throw URLError(.unsupportedURL)
	}
	public func deleteAgent(orgId: Org.ID, agentId: Agent.ID) async throws -> DeleteAgentResponse {
		throw URLError(.unsupportedURL)
	}
	public func listAgentSkills(orgId: Org.ID, agentId: Agent.ID) async throws -> [AgentSkill] {
		throw URLError(.unsupportedURL)
	}
	public func saveAgentSkill(
		orgId: Org.ID, agentId: Agent.ID, slug: String, input: AgentSkillInput
	) async throws -> SaveAgentSkillResponse {
		throw URLError(.unsupportedURL)
	}
	public func deleteAgentSkill(
		orgId: Org.ID, agentId: Agent.ID, slug: String
	) async throws -> DeleteAgentSkillResponse {
		throw URLError(.unsupportedURL)
	}
	public func getAgentWebhook(orgId: Org.ID, agentId: Agent.ID) async throws -> AgentWebhook {
		throw URLError(.unsupportedURL)
	}
	public func createOrRotateAgentWebhook(orgId: Org.ID, agentId: Agent.ID) async throws -> AgentWebhookCreated {
		throw URLError(.unsupportedURL)
	}
	public func setAgentWebhookEnabled(
		orgId: Org.ID, agentId: Agent.ID, enabled: Bool
	) async throws -> AgentWebhook {
		throw URLError(.unsupportedURL)
	}
	public func deleteAgentWebhook(orgId: Org.ID, agentId: Agent.ID) async throws -> DeleteAgentWebhookResponse {
		throw URLError(.unsupportedURL)
	}

	// Core operation-name aliases for the webhook endpoints.
	public func getWebhookEndpoint(orgId: Org.ID, agentId: Agent.ID) async throws -> AgentWebhook {
		try await getAgentWebhook(orgId: orgId, agentId: agentId)
	}
	public func createOrRotateWebhookEndpoint(
		orgId: Org.ID, agentId: Agent.ID
	) async throws -> AgentWebhookCreated {
		try await createOrRotateAgentWebhook(orgId: orgId, agentId: agentId)
	}
	public func setWebhookEndpointEnabled(
		orgId: Org.ID, agentId: Agent.ID, enabled: Bool
	) async throws -> AgentWebhook {
		try await setAgentWebhookEnabled(orgId: orgId, agentId: agentId, enabled: enabled)
	}
	public func deleteWebhookEndpoint(orgId: Org.ID, agentId: Agent.ID) async throws -> DeleteAgentWebhookResponse {
		try await deleteAgentWebhook(orgId: orgId, agentId: agentId)
	}

	public func exportAgent(orgId: Org.ID, agentId: Agent.ID) async throws -> AgentExportResponse {
		throw URLError(.unsupportedURL)
	}
	public func previewImport(
		orgId: Org.ID, definition: JSONValue
	) async throws -> AgentImportPreviewResponse {
		throw URLError(.unsupportedURL)
	}
	public func importAgent(
		orgId: Org.ID, definition: JSONValue
	) async throws -> AgentImportResponse {
		throw URLError(.unsupportedURL)
	}
	public func activity(orgId: Org.ID, days: Int) async throws -> Activity {
		throw URLError(.unsupportedURL)
	}
	public func settingsSpec(orgId: Org.ID, agentId: Agent.ID) async throws -> SettingsSpecResponse {
		throw URLError(.unsupportedURL)
	}
	public func reportMessage(
		conversationId: Agent.ID, messageId: String, reason: String, details: String?
	) async throws -> ReportMessageResponse {
		throw URLError(.unsupportedURL)
	}
	public func uploadFile(
		orgId: Org.ID, agentId: Agent.ID, filename: String, mediaType: String, data: Data
	) async throws -> UploadedFile {
		throw URLError(.unsupportedURL)
	}
	public func downloadFile(url: URL) async throws -> (data: Data, contentType: String?) {
		throw URLError(.unsupportedURL)
	}
	public func membersAndInvites(orgId: Org.ID) async throws -> MembersAndInvitesResponse {
		throw URLError(.unsupportedURL)
	}
	public func createInviteLink(orgId: Org.ID) async throws -> CreatedInviteResponse {
		throw URLError(.unsupportedURL)
	}
	public func revokeInvite(orgId: Org.ID, invitationId: String) async throws -> RevokedInviteResponse {
		throw URLError(.unsupportedURL)
	}
	public func acceptInvite(invitationId: String) async throws -> AcceptedInviteResponse {
		throw URLError(.unsupportedURL)
	}
	public func changeMemberRole(
		orgId: Org.ID, memberId: String, role: OrgRole
	) async throws -> UpdatedMemberRoleResponse {
		throw URLError(.unsupportedURL)
	}
	public func removeMember(orgId: Org.ID, memberId: String) async throws -> RemovedMemberResponse {
		throw URLError(.unsupportedURL)
	}
	public func leaveOrganization(orgId: Org.ID) async throws -> LeaveOrganizationResponse {
		throw URLError(.unsupportedURL)
	}
	public func usageSummary(orgId: Org.ID, detectedTimezone: String?) async throws -> UsageSummary {
		throw URLError(.unsupportedURL)
	}
	public func setOrgTimezone(orgId: Org.ID, timezone: String) async throws -> SetOrgTimezoneResponse {
		throw URLError(.unsupportedURL)
	}
	public func dailySpend(orgId: Org.ID, days: Int) async throws -> DailySpendResponse {
		throw URLError(.unsupportedURL)
	}
	public func ledgerEntries(orgId: Org.ID, page: Int, pageSize: Int) async throws -> LedgerEntriesResponse {
		throw URLError(.unsupportedURL)
	}
	public func providerKeys(orgId: Org.ID) async throws -> [OrgProviderKey] {
		throw URLError(.unsupportedURL)
	}
	public func addProviderKey(
		orgId: Org.ID, provider: String, input: OrgProviderKeyInput
	) async throws -> OrgProviderKey {
		throw URLError(.unsupportedURL)
	}
	public func rotateProviderKey(
		orgId: Org.ID, provider: String, input: OrgProviderKeyInput
	) async throws -> OrgProviderKey {
		throw URLError(.unsupportedURL)
	}
	public func testProviderKey(orgId: Org.ID, provider: String) async throws -> TestOrgProviderKeyResult {
		throw URLError(.unsupportedURL)
	}
	public func checkProviderConnection(
		orgId: Org.ID, provider: String, input: OrgProviderKeyInput
	) async throws -> TestOrgProviderKeyResult {
		throw URLError(.unsupportedURL)
	}
	public func providerModels(orgId: Org.ID, provider: String) async throws -> OrgProviderModelsResponse {
		throw URLError(.unsupportedURL)
	}
	public func deleteProviderKey(orgId: Org.ID, provider: String) async throws -> DeleteOrgProviderKeyResponse {
		throw URLError(.unsupportedURL)
	}
	public func mcpCatalog(query: String? = nil, limit: Int = 24) async throws -> McpCatalogResponse {
		throw URLError(.unsupportedURL)
	}
	public func getMcpServerSecretStatus(
		orgId: Org.ID, agentId: Agent.ID, serverName: String
	) async throws -> McpServerSecretStatus {
		throw URLError(.unsupportedURL)
	}
	public func setMcpServerSecret(
		orgId: Org.ID, agentId: Agent.ID, serverName: String, input: McpServerSecretInput
	) async throws -> McpServerSecretStatus {
		throw URLError(.unsupportedURL)
	}
	public func clearMcpServerSecret(
		orgId: Org.ID, agentId: Agent.ID, serverName: String
	) async throws -> McpServerSecretStatus {
		throw URLError(.unsupportedURL)
	}
	public func listWorkflowRuns(
		orgId: Org.ID, agentId: Agent.ID, limit: Int = 20
	) async throws -> [WorkflowRunSummary] {
		throw URLError(.unsupportedURL)
	}
	public func getWorkflowRun(
		orgId: Org.ID, agentId: Agent.ID, runId: String
	) async throws -> WorkflowRunDetail {
		throw URLError(.unsupportedURL)
	}
	public func startWorkflowRun(
		orgId: Org.ID, agentId: Agent.ID, workflow: String, input: String, idempotencyKey: String? = nil
	) async throws -> WorkflowRunDetail {
		throw URLError(.unsupportedURL)
	}
	public func cancelWorkflowRun(
		orgId: Org.ID, agentId: Agent.ID, runId: String
	) async throws -> WorkflowRunDetail {
		throw URLError(.unsupportedURL)
	}
	public func decideWorkflowApproval(
		orgId: Org.ID, agentId: Agent.ID, runId: String, stepId: String, approved: Bool, reason: String? = nil
	) async throws -> WorkflowRunDetail {
		throw URLError(.unsupportedURL)
	}
	public func isPlatformAdmin() async throws -> Bool { false }
	public func adminOrgs() async throws -> [AdminOrg] { throw URLError(.unsupportedURL) }
	public func adminReconcileRuns() async throws -> [AdminReconcileRun] { throw URLError(.unsupportedURL) }
	public func grantOrgCredits(
		orgId: Org.ID, amountUsd: String, ref: String? = nil
	) async throws -> GrantCreditsResponse {
		throw URLError(.unsupportedURL)
	}
	public func setOrgCaps(
		orgId: Org.ID, dailyCapUsd: String?, markupBps: Int
	) async throws -> SetOrgCapsResponse {
		throw URLError(.unsupportedURL)
	}
	public func setOrgSuspended(orgId: Org.ID, suspended: Bool) async throws -> SetOrgSuspendedResponse {
		throw URLError(.unsupportedURL)
	}
	public func setOrgVoice(orgId: Org.ID, enabled: Bool) async throws -> SetOrgVoiceResponse {
		throw URLError(.unsupportedURL)
	}
}
