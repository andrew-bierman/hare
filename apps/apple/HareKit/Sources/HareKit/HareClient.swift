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
	func deleteAccount() async throws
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
	public func deleteAccount() async throws { throw URLError(.unsupportedURL) }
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

/// Fixed data for previews and tests.
public actor StubHareClient: HareClient {
	public static let sampleOrgs = [
		Org(id: "org_personal", name: "Personal", slug: "personal", role: .owner),
		Org(id: "org_team", name: "Team", slug: "team", role: .member),
	]
	public static let sampleAgents: [Org.ID: [Agent]] = [
		"org_personal": [
			Agent(id: "agent_assistant", name: "Assistant", templateId: "assistant", modelId: "@cf/moonshotai/kimi-k2.6"),
			Agent(id: "agent_notes", name: "Notes", templateId: "assistant", modelId: "@cf/zai-org/glm-4.7-flash"),
		],
		"org_team": [
			Agent(id: "agent_support", name: "Support", templateId: "assistant", modelId: nil),
		],
	]

	public static let sampleAgentOptions = AgentOptions(
		templates: [
			AgentOptions.Template(
				id: "assistant", title: "Assistant",
				description: "A helpful general-purpose assistant.", category: "General",
				modelId: "@cf/moonshotai/kimi-k2.6"),
			AgentOptions.Template(
				id: "coder", title: "Coder",
				description: "Writes and reviews code with a concise style.", category: "Engineering",
				modelId: nil),
		],
		models: (StubHareClient.sampleCatalog[.chat] ?? []).map { model in
			AgentOptions.Model(
				id: model.id, label: model.label,
				price: .init(
					input: model.price["input"] ?? 0, output: model.price["output"] ?? 0,
					cachedInput: model.price["cachedInput"]),
				contextWindow: model.contextWindow)
		},
		byokModels: []
	)

	/// One MCP server in each state a member can act on, for the connected apps UI.
	public static let sampleMcpServers = [
		McpServerStatus(name: "github", url: "https://mcp.example.com/github", state: .ready),
		McpServerStatus(
			name: "linear", url: "https://mcp.example.com/linear", state: .authenticating,
			authUrl: "https://login.example.com/authorize"),
		McpServerStatus(
			name: "sentry", url: "https://mcp.example.com/sentry", state: .failed, error: "Connection timed out."),
		McpServerStatus(name: "legacy", url: "http://mcp.example.com/legacy", state: .rejected, error: "Use https."),
	]

	/// A short thread with a tool call, a list and code, for the transcript UI.
	public static let sampleThread = [
		UIMessage.user("What changed in the release, and is anything still failing?", id: "stub-1"),
		UIMessage(id: "stub-2", role: .assistant, parts: [
			["type": "reasoning", "text": "Look at the release notes first."],
			["type": "tool-web_search", "toolCallId": "call-1", "state": "output-available", "input": [:], "output": [:]],
			["type": "text", "text": """
				Three things changed in **0.4**:

				- Voice calls reconnect after a dropped network.
				- Reminders use the agent's own timezone.
				- Settings load from the server.

				One check still fails. Run it again with:

				```sh
				bun run test apps/agents
				```
				"""],
		]),
		UIMessage.user("Send the summary to the team.", id: "stub-3"),
		UIMessage(id: "stub-4", role: .assistant, parts: [
			["type": "text", "text": "I can post it once you approve."],
			["type": "tool-send_message", "toolCallId": "call-2", "state": "approval-requested", "input": [:],
				"approval": ["id": "approval-1"]],
		]),
	]

	/// A tall multi-screen thread with markdown, lists, code and tool cards for bottom-anchor scroll tests.
	public static let longSampleThread: [UIMessage] = {
		var result: [UIMessage] = [
			UIMessage.user("Opening message at the very top of the thread.", id: "stub-long-1"),
		]
		for index in 2...23 {
			if index.isMultiple(of: 2) {
				let reasoningText = JSONValue.string("Reviewing step \(index) across the workspace.")
				let callID = JSONValue.string("call-long-\(index)")
				let replyText = JSONValue.string("""
					Summary for turn **\(index)**:

					- Verified multi-paragraph markdown height during lazy scroll layout.
					- Checked that code blocks and tool pills expand beyond default row estimates.

					```sh
					swift test --filter ChatScrollStateTests
					```
					""")
				result.append(
					UIMessage(id: "stub-long-\(index)", role: .assistant, parts: [
						["type": "reasoning", "text": reasoningText],
						["type": "tool-web_search", "toolCallId": callID, "state": "output-available",
							"input": [:], "output": [:]],
						["type": "text", "text": replyText],
					])
				)
			} else {
				result.append(
					UIMessage.user(
						"Follow-up question #\(index): confirm the scroll position stays anchored to the newest reply.",
						id: "stub-long-\(index)"
					)
				)
			}
		}
		result.append(
			UIMessage(id: "stub-long-24", role: .assistant, parts: [
				["type": "text", "text": "Final message at the very bottom of the thread."],
			])
		)
		return result
	}()

	private var signedIn: Bool

	private var pausedAgentIDs: Set<Agent.ID> = []
	private var createdAgentsByOrg: [Org.ID: [Agent]] = [:]
	private var nextAgentNumber = 1
	private var stubPushDevices: [PushDevice] = []
	private var stubNotificationPreferences = NotificationPreferences.defaults
	private var nextPushDeviceNumber = 1
	private let stubTimestamp = "2026-12-28T00:00:00.000Z"
	private var skillsByAgent: [Agent.ID: [AgentSkill]] = [
		"agent_assistant": [
			AgentSkill(
				id: "skill_stub_1", agentId: "agent_assistant", slug: "weekly-status",
				title: "Weekly Status", description: "Draft a concise weekly status update.",
				body: "1. Summarize shipped work\n2. List blockers\n3. List next priorities",
				authoredBy: .user, createdAt: "2026-12-21T00:00:00.000Z",
				updatedAt: "2026-12-21T00:00:00.000Z"),
			AgentSkill(
				id: "skill_stub_2", agentId: "agent_assistant", slug: "release-notes",
				title: "Release Notes", description: "Turn merged changes into concise release notes.",
				body: "Group changes into highlights, fixes, and breaking changes.",
				authoredBy: .agent, createdAt: "2026-12-22T00:00:00.000Z",
				updatedAt: "2026-12-22T00:00:00.000Z"),
		],
	]
	private var nextSkillNumber = 3
	private var workflowRunsByAgent: [Agent.ID: [WorkflowRunDetail]] = [
		"agent_assistant": [
			WorkflowRunDetail(
				runId: "wfr_stub_1",
				agentId: "agent_assistant",
				workflow: "release-prep",
				trigger: .api,
				status: .waiting,
				costMicroUsd: 14_200,
				createdAt: 1_766_880_000_000,
				input: "Prepare release notes for v1.4",
				steps: [
					WorkflowStepRun(
						id: "draft",
						type: .agent,
						status: .completed,
						text: "Drafted release summary with 4 highlights and 2 bug fixes.",
						costMicroUsd: 14_200,
						startedAt: 1_766_880_001_000,
						endedAt: 1_766_880_006_000),
					WorkflowStepRun(
						id: "approve",
						type: .approval,
						status: .waiting,
						text: "Publish the drafted release notes to #announcements?",
						startedAt: 1_766_880_006_500),
					WorkflowStepRun(
						id: "publish",
						type: .agent,
						status: .pending),
				]),
		],
	]
	private var nextWorkflowRunNumber = 2
	private var webhooksByAgent: [Agent.ID: AgentWebhook] = [
		"agent_assistant": AgentWebhook(
			configured: true,
			endpointId: "wh_stub_1",
			url: "https://hare.example/hooks/agents/agent_assistant/wh_stub_1",
			enabled: true,
			targetUserId: "user_stub",
			createdAt: "2026-12-28T00:00:00.000Z",
			updatedAt: "2026-12-28T00:00:00.000Z")
	]
	private var nextWebhookNumber = 2
	private var nextWebhookSecretNumber = 1
	private var joinedOrgs: [Org] = []
	private var connectedAppsState: [ConnectedOAuthApp] = [
		ConnectedOAuthApp(
			consentId: "consent_stub_1",
			clientId: "claude-desktop",
			clientName: "Claude Desktop",
			clientUri: "https://claude.ai",
			clientDisabled: false,
			scopes: ["hare:read", "hare:write"],
			organizationId: "org_personal",
			organizationName: "Personal",
			createdAt: "2026-12-20T12:00:00.000Z",
			updatedAt: "2026-12-26T18:30:00.000Z"),
	]
	private var linkedAccountsState: [LinkedAccount] = [
		LinkedAccount(
			id: "acc_stub_github",
			providerId: "github",
			accountId: "12345",
			createdAt: "2026-12-01T10:00:00.000Z",
			updatedAt: "2026-12-01T10:00:00.000Z"),
		LinkedAccount(
			id: "acc_stub_apple",
			providerId: "apple",
			accountId: "001234.abcd",
			createdAt: "2026-12-10T10:00:00.000Z",
			updatedAt: "2026-12-10T10:00:00.000Z"),
	]

	private let schema: JSONValue
	private let deleteAccountFails: Bool
	private let mcpServers: [McpServerStatus]
	private let stubActivity: StubActivity
	private let firstReplyFails: Bool
	private let thread: [UIMessage]

	public init(
		signedIn: Bool = false, schema: JSONValue = [:], deleteAccountFails: Bool = false,
		mcpServers: [McpServerStatus] = [], activity: StubActivity = .empty, firstReplyFails: Bool = false,
		thread: [UIMessage] = []
	) {
		self.signedIn = signedIn
		self.schema = schema
		self.deleteAccountFails = deleteAccountFails
		self.mcpServers = mcpServers
		stubActivity = activity
		self.firstReplyFails = firstReplyFails
		self.thread = thread
	}

	public func hasSession() async -> Bool { signedIn }
	public func signIn(using authenticate: WebAuthenticate) async throws { signedIn = true }
	public func signInWithApple(_ credential: AppleSignInCredential) async throws { signedIn = true }
	public func signOut() async { signedIn = false }
	public func deleteAccount() async throws {
		if deleteAccountFails {
			throw APIError.server(status: 500, error: "INTERNAL", message: "Could not delete your account.")
		}
		signedIn = false
	}
	public func orgs() async throws -> [Org] {
		(Self.sampleOrgs + joinedOrgs).filter { !leftOrgs.contains($0.id) }
	}
	public func connectedApps() async throws -> [ConnectedOAuthApp] { connectedAppsState }
	public func revokeConnectedApp(consentId: String) async throws -> RevokedConnectedOAuthAppResponse {
		guard let index = connectedAppsState.firstIndex(where: { $0.consentId == consentId }) else {
			throw APIError.server(status: 404, error: "NOT_FOUND", message: "Connected application not found.")
		}
		connectedAppsState.remove(at: index)
		return RevokedConnectedOAuthAppResponse(revoked: true, consentId: consentId)
	}
	public func linkedAccounts() async throws -> [LinkedAccount] { linkedAccountsState }
	public func unlinkAccount(accountId: String) async throws -> UnlinkedAccountResponse {
		guard let index = linkedAccountsState.firstIndex(where: { $0.id == accountId }) else {
			throw APIError.server(status: 404, error: "NOT_FOUND", message: "Linked sign-in method not found.")
		}
		guard linkedAccountsState.count > 1 else {
			throw APIError.server(
				status: 400,
				error: "BAD_REQUEST",
				message: "Keep at least one sign-in method linked so you can sign back in.")
		}
		linkedAccountsState.remove(at: index)
		return UnlinkedAccountResponse(unlinked: true, accountId: accountId)
	}
	public func currentUser() async throws -> Me.User? {
		Me.User(id: "user_stub", name: "Ada Lovelace", email: "ada@example.com", image: nil)
	}

	public func agents(orgId: Org.ID) async throws -> [Agent] {
		let created = createdAgentsByOrg[orgId] ?? []
		let base = Self.sampleAgents[orgId] ?? []
		return (created + base).map { agent in
			guard pausedAgentIDs.contains(agent.id) else { return agent }
			return Agent(
				id: agent.id, name: agent.name, templateId: agent.templateId, status: .suspended,
				createdAt: agent.createdAt, modelId: agent.modelId, timezone: agent.timezone)
		}
	}

	public func agentOptions(orgId: Org.ID) async throws -> AgentOptions {
		Self.sampleAgentOptions
	}

	public func createAgent(
		orgId: Org.ID, templateId: String, name: String, modelId: String
	) async throws -> CreateAgentResponse {
		let id = "agent_created_\(nextAgentNumber)"
		nextAgentNumber += 1
		let agent = Agent(
			id: id, name: name, templateId: templateId, status: .active, createdAt: stubTimestamp,
			modelId: modelId)
		createdAgentsByOrg[orgId, default: []].insert(agent, at: 0)
		return CreateAgentResponse(id: id)
	}

	public func setAgentPaused(
		orgId: Org.ID, agentId: Agent.ID, paused: Bool
	) async throws -> SetAgentPausedResponse {
		if paused {
			pausedAgentIDs.insert(agentId)
		} else {
			pausedAgentIDs.remove(agentId)
		}
		return SetAgentPausedResponse(paused: paused)
	}

	public func listAgentSkills(orgId: Org.ID, agentId: Agent.ID) async throws -> [AgentSkill] {
		(skillsByAgent[agentId] ?? []).filter { $0.status == .active }
	}

	public func saveAgentSkill(
		orgId: Org.ID, agentId: Agent.ID, slug: String, input: AgentSkillInput
	) async throws -> SaveAgentSkillResponse {
		let normalized = Self.normalizeSkillSlug(slug)
		let title = input.title.trimmingCharacters(in: .whitespacesAndNewlines)
		let description = input.description.trimmingCharacters(in: .whitespacesAndNewlines)
		let body = input.body.trimmingCharacters(in: .whitespacesAndNewlines)
		var list = skillsByAgent[agentId] ?? []
		if let index = list.firstIndex(where: { $0.slug == normalized }) {
			let existing = list[index]
			let skill = AgentSkill(
				id: existing.id, agentId: agentId, slug: normalized, title: title, description: description,
				body: body, status: .active, authoredBy: .user, lastUsedAt: existing.lastUsedAt,
				archivedAt: nil, createdAt: existing.createdAt, updatedAt: stubTimestamp)
			list[index] = skill
			skillsByAgent[agentId] = list
			return SaveAgentSkillResponse(skill: skill, created: false, reactivated: existing.status == .archived)
		}
		let id = "skill_stub_\(nextSkillNumber)"
		nextSkillNumber += 1
		let skill = AgentSkill(
			id: id, agentId: agentId, slug: normalized, title: title, description: description,
			body: body, status: .active, authoredBy: .user, createdAt: stubTimestamp,
			updatedAt: stubTimestamp)
		list.append(skill)
		skillsByAgent[agentId] = list
		return SaveAgentSkillResponse(skill: skill, created: true, reactivated: false)
	}

	public func deleteAgentSkill(
		orgId: Org.ID, agentId: Agent.ID, slug: String
	) async throws -> DeleteAgentSkillResponse {
		let normalized = Self.normalizeSkillSlug(slug)
		var list = skillsByAgent[agentId] ?? []
		guard let index = list.firstIndex(where: { $0.slug == normalized }) else {
			return DeleteAgentSkillResponse(archived: false, slug: normalized)
		}
		let existing = list[index]
		list[index] = AgentSkill(
			id: existing.id, agentId: existing.agentId, slug: existing.slug, command: existing.command,
			title: existing.title, description: existing.description, body: existing.body,
			status: .archived, authoredBy: existing.authoredBy, lastUsedAt: existing.lastUsedAt,
			archivedAt: stubTimestamp, createdAt: existing.createdAt, updatedAt: stubTimestamp)
		skillsByAgent[agentId] = list
		return DeleteAgentSkillResponse(archived: true, slug: normalized)
	}

	public func exportAgent(
		orgId: Org.ID, agentId: Agent.ID
	) async throws -> AgentExportResponse {
		let read = try await agentDefinition(orgId: orgId, agentId: agentId)
		let summary = Self.previewSummary(from: read.definition)
		let droppedSubAgents = read.definition["subAgents"]?["agents"]?.array?.count ?? 0
		let droppedWorkflowAgents = (read.definition["workflows"]?.array ?? []).reduce(0) { count, workflow in
			let steps = workflow["steps"]?.array ?? []
			return count
				+ steps.filter { step in
					step["type"]?.string == "agent" && step["agentId"] != nil
				}.count
		}
		return AgentExportResponse(
			exportedAt: stubTimestamp, definition: read.definition,
			capabilities: summary.capabilities, droppedSubAgents: droppedSubAgents,
			droppedWorkflowAgents: droppedWorkflowAgents, preview: summary)
	}

	public func previewImport(
		orgId: Org.ID, definition: JSONValue
	) async throws -> AgentImportPreviewResponse {
		let resolved = try Self.unwrapImportDefinition(definition)
		let summary = Self.previewSummary(from: resolved)
		return AgentImportPreviewResponse(
			definition: resolved, notices: [], capabilities: summary.capabilities, preview: summary)
	}

	public func importAgent(
		orgId: Org.ID, definition: JSONValue
	) async throws -> AgentImportResponse {
		let preview = try await previewImport(orgId: orgId, definition: definition)
		let id = "agent_imported_\(nextAgentNumber)"
		nextAgentNumber += 1
		let agent = Agent(
			id: id, name: preview.preview.name, templateId: "imported", status: .active,
			createdAt: stubTimestamp, modelId: preview.preview.model.id)
		createdAgentsByOrg[orgId, default: []].insert(agent, at: 0)
		return AgentImportResponse(
			id: id, definition: preview.definition, notices: preview.notices,
			capabilities: preview.capabilities, preview: preview.preview)
	}

	private static func unwrapImportDefinition(_ input: JSONValue) throws -> JSONValue {
		guard input.object != nil else {
			throw APIError.server(
				status: 400, error: "BAD_REQUEST",
				message: "Import a JSON file with an agent definition.")
		}
		if input["format"] != nil || input["exportedAt"] != nil {
			guard input["format"]?.string == AgentExportFormat.identifier else {
				throw APIError.server(
					status: 400, error: "BAD_REQUEST",
					message: "Not a hare agent export: format: invalid.")
			}
			guard input["version"]?.number == Double(AgentExportFormat.version) else {
				throw APIError.server(
					status: 400, error: "BAD_REQUEST",
					message: "Not a hare agent export: version: invalid.")
			}
			guard let definition = input["definition"], definition.object != nil else {
				throw APIError.server(
					status: 400, error: "BAD_REQUEST",
					message: "Exported definition is invalid.")
			}
			return definition
		}
		return input
	}

	private static func previewSummary(from definition: JSONValue) -> AgentImportPreviewSummary {
		let model = definition["model"]
		let modelID = model?["id"]?.string ?? ""
		let fallbackID = model?["fallbackId"]?.string ?? modelID
		let effort = model?["reasoningEffort"]?.string ?? "provider-default"
		let voice = definition["voice"]
		let tts = voice?["tts"]
		let stt = voice?["stt"]
		let enabled = voice?["enabled"]?.bool ?? false

		let toolFlags: [(String, String)] = [
			("toolSearch", "tool-search"),
			("webSearch", "web-search"),
			("webFetch", "web-fetch"),
			("reminders", "reminders"),
			("historySearch", "history-search"),
			("workspace", "workspace"),
			("codeExecution", "code-execution"),
			("browser", "browser"),
		]
		let tools = definition["tools"]
		let toolNames = toolFlags.compactMap { pair in
			tools?[pair.0]?.bool == true ? pair.1 : nil
		}
		let mcpServers = (definition["mcp"]?["servers"]?.array ?? []).compactMap { server -> AgentImportPreviewSummary.McpServer? in
			guard let name = server["name"]?.string, let url = server["url"]?.string else { return nil }
			return AgentImportPreviewSummary.McpServer(
				name: name, url: url, approval: server["approval"]?.string ?? "auto")
		}
		var capabilities = ["chat"]
		if tools?["webSearch"]?.bool == true || tools?["webFetch"]?.bool == true {
			capabilities.append("web")
		}
		if tools?["reminders"]?.bool == true { capabilities.append("reminders") }
		if tools?["workspace"]?.bool == true { capabilities.append("workspace") }
		if tools?["codeExecution"]?.bool == true { capabilities.append("code") }
		if tools?["browser"]?.bool == true { capabilities.append("browser") }
		if !mcpServers.isEmpty { capabilities.append("mcp-client") }
		if enabled { capabilities.append("voice") }
		if definition["workflows"]?.array?.isEmpty == false { capabilities.append("workflows") }

		return AgentImportPreviewSummary(
			name: definition["name"]?.string ?? "Agent",
			model: .init(id: modelID, fallbackId: fallbackID, reasoningEffort: effort),
			voice: .init(
				enabled: enabled, ttsModel: tts?["model"]?.string ?? "",
				sttModel: stt?["model"]?.string ?? "", speaker: tts?["speaker"]?.string ?? ""),
			tools: toolNames, mcpServers: mcpServers, capabilities: capabilities)
	}

	public func listWorkflowRuns(
		orgId: Org.ID, agentId: Agent.ID, limit: Int = 20
	) async throws -> [WorkflowRunSummary] {
		let runs = workflowRunsByAgent[agentId] ?? []
		return Array(runs.prefix(max(1, limit)).map(\.summary))
	}

	public func getWorkflowRun(
		orgId: Org.ID, agentId: Agent.ID, runId: String
	) async throws -> WorkflowRunDetail {
		guard let run = (workflowRunsByAgent[agentId] ?? []).first(where: { $0.runId == runId }) else {
			throw APIError.server(status: 404, error: "NOT_FOUND", message: "Workflow run not found.")
		}
		return run
	}

	public func startWorkflowRun(
		orgId: Org.ID, agentId: Agent.ID, workflow: String, input: String, idempotencyKey: String? = nil
	) async throws -> WorkflowRunDetail {
		let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
		let run = WorkflowRunDetail(
			runId: "wfr_stub_\(nextWorkflowRunNumber)",
			agentId: agentId,
			workflow: workflow,
			trigger: .api,
			status: .waiting,
			costMicroUsd: 0,
			createdAt: nowMs,
			input: input,
			steps: [
				WorkflowStepRun(
					id: "draft",
					type: .agent,
					status: .completed,
					text: "Processed input: \(input)",
					startedAt: nowMs,
					endedAt: nowMs + 500),
				WorkflowStepRun(
					id: "approve",
					type: .approval,
					status: .waiting,
					text: "Approve continuing workflow \(workflow)?",
					startedAt: nowMs + 500),
			])
		nextWorkflowRunNumber += 1
		var list = workflowRunsByAgent[agentId] ?? []
		list.insert(run, at: 0)
		workflowRunsByAgent[agentId] = list
		return run
	}

	public func cancelWorkflowRun(
		orgId: Org.ID, agentId: Agent.ID, runId: String
	) async throws -> WorkflowRunDetail {
		var list = workflowRunsByAgent[agentId] ?? []
		guard let index = list.firstIndex(where: { $0.runId == runId }) else {
			throw APIError.server(status: 404, error: "NOT_FOUND", message: "Workflow run not found.")
		}
		let existing = list[index]
		let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
		let updatedSteps = existing.steps.map { step in
			step.status == .pending || step.status == .running || step.status == .waiting
				? WorkflowStepRun(
					id: step.id, type: step.type, status: .cancelled, text: step.text,
					output: step.output, error: step.error, costMicroUsd: step.costMicroUsd,
					startedAt: step.startedAt, endedAt: nowMs)
				: step
		}
		let updated = WorkflowRunDetail(
			runId: existing.runId, agentId: existing.agentId, workflow: existing.workflow,
			trigger: existing.trigger, status: .cancelled, error: existing.error,
			costMicroUsd: existing.costMicroUsd, createdAt: existing.createdAt, endedAt: nowMs,
			input: existing.input, steps: updatedSteps)
		list[index] = updated
		workflowRunsByAgent[agentId] = list
		return updated
	}

	public func decideWorkflowApproval(
		orgId: Org.ID, agentId: Agent.ID, runId: String, stepId: String, approved: Bool, reason: String? = nil
	) async throws -> WorkflowRunDetail {
		var list = workflowRunsByAgent[agentId] ?? []
		guard let index = list.firstIndex(where: { $0.runId == runId }) else {
			throw APIError.server(status: 404, error: "NOT_FOUND", message: "Workflow run not found.")
		}
		let existing = list[index]
		let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
		let trimmedReason = reason?.trimmingCharacters(in: .whitespacesAndNewlines)
		let updatedSteps = existing.steps.map { step -> WorkflowStepRun in
			if step.id == stepId {
				return WorkflowStepRun(
					id: step.id, type: step.type, status: approved ? .completed : .failed,
					text: step.text, output: step.output,
					error: approved ? nil : (trimmedReason?.isEmpty == false ? trimmedReason : "Rejected"),
					costMicroUsd: step.costMicroUsd, startedAt: step.startedAt, endedAt: nowMs)
			}
			if step.status == .pending {
				return WorkflowStepRun(
					id: step.id, type: step.type, status: approved ? .completed : .skipped,
					text: approved ? "Completed after approval." : nil,
					output: step.output, error: step.error, costMicroUsd: step.costMicroUsd,
					startedAt: approved ? nowMs : nil, endedAt: nowMs)
			}
			return step
		}
		let updated = WorkflowRunDetail(
			runId: existing.runId, agentId: existing.agentId, workflow: existing.workflow,
			trigger: existing.trigger, status: approved ? .completed : .failed,
			error: approved ? nil : (trimmedReason?.isEmpty == false ? trimmedReason : "Rejected"),
			costMicroUsd: existing.costMicroUsd, createdAt: existing.createdAt, endedAt: nowMs,
			input: existing.input, steps: updatedSteps)
		list[index] = updated
		workflowRunsByAgent[agentId] = list
		return updated
	}

	public func getAgentWebhook(orgId: Org.ID, agentId: Agent.ID) async throws -> AgentWebhook {
		guard let webhook = webhooksByAgent[agentId], webhook.configured else { return .unconfigured }
		return webhook
	}

	public func createOrRotateAgentWebhook(
		orgId: Org.ID, agentId: Agent.ID
	) async throws -> AgentWebhookCreated {
		let existing = webhooksByAgent[agentId]
		let endpointID: String
		if let currentID = existing?.endpointId, existing?.configured == true {
			endpointID = currentID
		} else {
			endpointID = "wh_stub_\(nextWebhookNumber)"
			nextWebhookNumber += 1
		}
		let endpoint = AgentWebhook(
			configured: true,
			endpointId: endpointID,
			url: "https://hare.example/hooks/agents/\(agentId)/\(endpointID)",
			enabled: existing?.enabled ?? true,
			targetUserId: existing?.targetUserId ?? "user_stub",
			createdAt: existing?.createdAt ?? stubTimestamp,
			updatedAt: stubTimestamp,
			lastReceivedAt: existing?.lastReceivedAt,
			lastStatus: existing?.lastStatus)
		webhooksByAgent[agentId] = endpoint
		let secret = "whsec_stub_\(nextWebhookSecretNumber)"
		nextWebhookSecretNumber += 1
		return AgentWebhookCreated(endpoint: endpoint, secret: secret)
	}

	public func setAgentWebhookEnabled(
		orgId: Org.ID, agentId: Agent.ID, enabled: Bool
	) async throws -> AgentWebhook {
		guard let existing = webhooksByAgent[agentId], existing.configured else {
			throw APIError.server(status: 404, error: "NOT_FOUND", message: "Webhook endpoint not found.")
		}
		let updated = existing.settingEnabled(enabled)
		webhooksByAgent[agentId] = updated
		return updated
	}

	public func deleteAgentWebhook(
		orgId: Org.ID, agentId: Agent.ID
	) async throws -> DeleteAgentWebhookResponse {
		let deleted = webhooksByAgent.removeValue(forKey: agentId)?.configured == true
		return DeleteAgentWebhookResponse(deleted: deleted)
	}

	private static func normalizeSkillSlug(_ raw: String) -> String {
		let allowed = Set("abcdefghijklmnopqrstuvwxyz0123456789")
		let pieces = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
			.split { !allowed.contains($0) }
		return pieces.joined(separator: "-")
	}

	public func activity(orgId: Org.ID, days: Int) async throws -> Activity {
		switch stubActivity {
		case .unsupported: throw APIError.server(status: 404, error: "NOT_FOUND", message: "Not found.")
		case .sample where orgId == Self.sampleOrgs[0].id: .sample()
		case .sample, .empty: Activity(days: days)
		}
	}

	public func connectToken(orgId: Org.ID, agentId: Agent.ID) async throws -> ConnectToken {
		ConnectToken(token: "stub", agent: "hare-chat", name: "\(agentId).stub")
	}

	public func openChat(orgId: Org.ID, agentId: Agent.ID) async throws -> any ChatSocket {
		StubChatSocket(mcpServers: mcpServers, firstReplyFails: firstReplyFails, thread: thread)
	}

	public func openVoice(orgId: Org.ID, agentId: Agent.ID) async throws -> any VoiceSocket {
		throw URLError(.unsupportedURL)
	}

	public static let sampleCatalog: [CatalogKind: [CatalogModel]] = [
		.chat: [
			CatalogModel(
				id: "@cf/moonshotai/kimi-k2.6", label: "kimi-k2.6", price: ["input": 600_000, "output": 2_500_000],
				contextWindow: 256_000, efforts: ["low", "medium", "high"]),
			CatalogModel(
				id: "@cf/google/gemma-4-26b-a4b-it", label: "gemma-4-26b-a4b-it",
				price: ["input": 100_000, "output": 300_000], contextWindow: 128_000),
		],
		.tts: [
			CatalogModel(
				id: "@cf/deepgram/aura-1", label: "aura-1", price: ["per 1k characters": 15000],
				voices: ["asteria", "luna"]),
		],
		.stt: [CatalogModel(id: "@cf/deepgram/flux", label: "flux", price: ["per audio minute": 5200])],
	]

	private var versions: [Agent.ID: (Int, JSONValue)] = [:]

	public func catalog(_ kind: CatalogKind) async throws -> [CatalogModel] {
		Self.sampleCatalog[kind] ?? []
	}

	public static let sampleMcpCatalogEntries: [McpCatalogEntry] = [
		McpCatalogEntry(
			id: "openmemory", name: "openmemory", title: "OpenMemory",
			description: "Persistent, graph-aware personal memory across conversations.",
			url: "https://openmemory.biermancollective.com/mcp", transport: "streamable-http",
			source: "curated", requiresAuth: true, category: "data"),
		McpCatalogEntry(
			id: "cirque", name: "cirque", title: "Cirque",
			description: "Ski resort snow conditions, lift status, and mountain forecasts.",
			url: "https://mcp.cirque.ski/mcp", transport: "streamable-http",
			source: "curated"),
	]

	public func mcpCatalog(query: String? = nil, limit: Int = 24) async throws -> McpCatalogResponse {
		let trimmed = query?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
		let filtered = trimmed.isEmpty
			? Self.sampleMcpCatalogEntries
			: Self.sampleMcpCatalogEntries.filter {
				"\($0.id) \($0.name) \($0.title) \($0.description)".lowercased().contains(trimmed)
			}
		return McpCatalogResponse(entries: Array(filtered.prefix(limit)), degraded: false)
	}

	/// The definition schema to build the form from; empty (every row read-only) unless one is given.
	public func definitionSchema() async throws -> JSONValue { schema }

	public func agentDefinition(orgId: Org.ID, agentId: Agent.ID) async throws -> AgentDefinitionResponse {
		let agent = Self.sampleAgents[orgId]?.first { $0.id == agentId }
		let (version, definition) = versions[agentId] ?? (1, [
			"schema": "hare.agent/v1", "host": "chat", "name": .string(agent?.name ?? agentId), "description": "",
			"model": [
				"id": .string(agent?.modelId ?? "@cf/moonshotai/kimi-k2.6"), "fallbackId": "@cf/google/gemma-4-26b-a4b-it",
				"reasoningEffort": "provider-default", "requestTimeoutMs": 60000, "sessionAffinity": true,
				"sampling": ["temperature": 0.7],
			],
			"instructions": "You are a helpful assistant.",
			"memory": ["enabled": true, "maxTokens": 4000],
			"tools": ["toolSearch": true, "webSearch": true, "webFetch": true, "reminders": true, "historySearch": true,
				"workspace": false, "maxResultChars": 8000],
			"voice": [
				"tts": ["model": "@cf/deepgram/aura-1", "speaker": "asteria"], "stt": ["model": "@cf/deepgram/flux"],
			],
			"limits": ["dailyCapUsd": 5], "timezone": "UTC", "mcp": ["servers": []],
		])
		let canEdit = Self.sampleOrgs.first { $0.id == orgId }?.role != .member
		return AgentDefinitionResponse(
			agent: .init(id: agentId, name: agent?.name ?? agentId, version: version), canEdit: canEdit,
			definition: definition, sent: .init(model: "low", fallback: "provider-default"))
	}

	/// A small spec in the hare catalog's shape, over the stub definition, for previews and tests.
	public func settingsSpec(orgId: Org.ID, agentId: Agent.ID) async throws -> SettingsSpecResponse {
		let read = try await agentDefinition(orgId: orgId, agentId: agentId)
		func field(_ type: String, _ path: String, _ label: String, _ extra: [String: JSONValue] = [:]) -> JSONValue {
			var props: [String: JSONValue] = [
				"label": .string(label), "hint": .null, "disabled": .bool(!read.canEdit),
				"value": ["$bindState": .string("/definition/" + path.replacingOccurrences(of: ".", with: "/"))],
			]
			props.merge(extra) { $1 }
			return ["type": .string(type), "props": .object(props)]
		}
		let chat: [JSONValue] = (Self.sampleCatalog[.chat] ?? []).map {
			["value": .string($0.id), "label": .string($0.label), "detail": .string(Price.chat($0))]
		}
		let custom: JSONValue = [
			"label": "Custom Model", "placeholder": "provider/model", "hint": "Runs on your organization's own key.",
		]
		let speech: [JSONValue] = [
			["value": "@cf/deepgram/aura-1", "label": "aura-1", "detail": .null],
			["value": "openai/tts-1", "label": "tts-1", "detail": "Runs on your organization's own OpenAI key"],
		]
		let transcription: [JSONValue] = [
			["value": "@cf/deepgram/flux", "label": "flux", "detail": .null],
			["value": "openai/whisper-1", "label": "whisper-1", "detail": "Needs an active OpenAI key for this organization"],
		]
		let speakers: JSONValue = [
			"path": "/definition/voice/tts/model",
			"options": [
				"@cf/deepgram/aura-1": [["value": "asteria", "label": "asteria"], ["value": "luna", "label": "luna"]],
				"openai/tts-1": [["value": "alloy", "label": "alloy"], ["value": "nova", "label": "nova"]],
			],
		]
		let speakerResets: JSONValue = [
			"path": "/definition/voice/tts/speaker",
			"options": ["@cf/deepgram/aura-1": ["asteria", "luna"], "openai/tts-1": ["alloy", "nova"]],
		]
		let serverFields: [JSONValue] = [
			["key": "name", "label": "Name", "kind": "text"],
			["key": "url", "label": "Url", "kind": "text"],
			["key": "transport", "label": "Transport", "kind": "choice", "options": ["auto", "sse", "streamable-http"]],
		]
		let servers = field("ListEditor", "mcp.servers", "Servers", ["maxItems": 10, "itemFields": .array(serverFields)])
		let spec: JSONValue = [
			"root": "settings",
			"elements": [
				"settings": ["type": "Form", "props": ["title": "Settings", "canEdit": .bool(read.canEdit),
					"pages": [["id": "page-model", "title": "Model"], ["id": "page-chat", "title": "Chat"],
						["id": "page-tools", "title": "Tools"], ["id": "page-voice", "title": "Voice"],
						["id": "page-mcp", "title": "MCP"]]],
					"children": ["page-model", "page-chat", "page-tools", "page-voice", "page-mcp"]],
				"page-model": ["type": "Page", "props": ["title": "Model"],
					"children": ["section-model-0", "section-model-1", "section-model-2"]],
				"section-model-0": ["type": "Section", "props": ["title": "Model", "footer": "Priced from the live catalog."],
					"children": ["model.id", "model.requestTimeoutMs", "model.sessionAffinity"]],
				"model.id": field("Picker", "model.id", "Chat model", ["options": .array(chat), "custom": custom]),
				"model.requestTimeoutMs": field("Stepper", "model.requestTimeoutMs", "Request timeout (seconds)",
					["min": 1000, "max": 300_000, "step": 5, "scale": 1000, "integer": true]),
				"model.sessionAffinity": field("Toggle", "model.sessionAffinity", "Session affinity"),
				"section-model-1": ["type": "Section", "props": ["title": "Sampling", "footer": "Applies from the next turn."],
					"children": ["model.sampling.temperature"]],
				"model.sampling.temperature": field("Stepper", "model.sampling.temperature", "Temperature",
					["min": 0, "max": 2, "step": 0.1, "scale": 1, "integer": false]),
				"section-model-2": ["type": "Section", "props": ["title": "Agent", "footer": .null],
					"children": ["name", "description"]],
				"name": field("TextField", "name", "Name", ["multiline": false]),
				"description": field("TextField", "description", "Description", ["multiline": true]),
				"page-chat": ["type": "Page", "props": ["title": "Chat"], "children": ["section-chat-0"]],
				"section-chat-0": ["type": "Section", "props": ["title": "Instructions", "footer": .null],
					"children": ["instructions", "memory.enabled"]],
				"instructions": field("TextField", "instructions", "Standing instructions", ["multiline": true]),
				"memory.enabled": field("Toggle", "memory.enabled", "Memory"),
				"page-tools": ["type": "Page", "props": ["title": "Tools"], "children": ["section-tools-0"]],
				"section-tools-0": ["type": "Section", "props": ["title": "Tools", "footer": .null],
					"children": ["tools.webSearch", "tools.future"]],
				"tools.webSearch": field("Toggle", "tools.webSearch", "Web search"),
				"tools.future": ["type": "FutureWidget", "props": ["label": "Something newer"]],
				"page-voice": ["type": "Page", "props": ["title": "Voice"], "children": ["section-voice-0"]],
				"section-voice-0": ["type": "Section", "props": ["title": "Voice", "footer": .null],
					"children": ["voice.tts.model", "voice.tts.speaker", "voice.stt.model"]],
				"voice.tts.model": field("Picker", "voice.tts.model", "Text to speech",
					["options": .array(speech), "custom": custom, "resets": speakerResets]),
				"voice.tts.speaker": field("Picker", "voice.tts.speaker", "Speaker",
					["options": [], "optionsBy": speakers, "textWhenUnlisted": true]),
				"voice.stt.model": field("Picker", "voice.stt.model", "Speech to text",
					["options": .array(transcription), "custom": custom]),
				"page-mcp": ["type": "Page", "props": ["title": "MCP"], "children": ["section-mcp-0"]],
				"section-mcp-0": ["type": "Section", "props": ["title": "MCP servers", "footer": .null],
					"children": ["mcp.servers"]],
				"mcp.servers": servers,
			],
			"state": ["definition": read.definition],
		]
		return SettingsSpecResponse(
			agent: .init(id: agentId, name: read.agent.name, versionNumber: read.agent.versionNumber), canEdit: read.canEdit,
			spec: spec)
	}

	public func saveVersion(orgId: Org.ID, agentId: Agent.ID, definition: JSONValue) async throws -> SaveVersionResponse {
		let next = (versions[agentId]?.0 ?? 1) + 1
		versions[agentId] = (next, definition)
		return SaveVersionResponse(versionId: "v\(next)", versionNumber: next)
	}

	public func reportMessage(
		conversationId: Agent.ID, messageId: String, reason: String, details: String?
	) async throws -> ReportMessageResponse {
		ReportMessageResponse(
			id: "report_stub", status: "open", messageId: messageId, conversationId: conversationId,
			createdAt: "2026-12-21T00:00:00.000Z")
	}

	public func uploadFile(
		orgId: Org.ID, agentId: Agent.ID, filename: String, mediaType: String, data: Data
	) async throws -> UploadedFile {
		let id = "file_\(UUID().uuidString.lowercased())"
		let safeName = AttachmentLimits.sanitizeFilename(filename, mediaType: mediaType)
		let url = "data:\(mediaType);base64,\(data.base64EncodedString())"
		return UploadedFile(
			id: id, filename: safeName, mediaType: mediaType, size: data.count, url: url,
			workspacePath: "/workspace/uploads/\(id)/\(safeName)", createdAt: "2026-12-27T00:00:00.000Z")
	}

	public func downloadFile(url: URL) async throws -> (data: Data, contentType: String?) {
		if let decoded = AttachmentLimits.decodeDataURL(url.absoluteString) {
			return (decoded.data, decoded.mediaType)
		}
		return (Data("Sample attachment".utf8), "text/plain")
	}

	private var invitesByOrg: [Org.ID: [OrgInvitation]] = [
		"org_personal": [
			OrgInvitation(id: "inv_sample_1", role: .member, expiresAt: "2027-01-01T00:00:00.000Z")
		]
	]
	private var leftOrgs: Set<Org.ID> = []
	private var membersByOrg: [Org.ID: [OrgMember]] = [:]
	private var timezoneByOrg: [Org.ID: String] = [
		"org_personal": "America/New_York",
		"org_team": "UTC",
	]
	private var keysByOrg: [Org.ID: [OrgProviderKey]] = [
		"org_personal": [
			OrgProviderKey(
				id: "key_openai", organizationId: "org_personal", provider: "openai", last4: "4242",
				status: .active, verifiedAt: "2026-12-25T12:00:00.000Z"),
			OrgProviderKey(
				id: "key_cf", organizationId: "org_personal", provider: "cfgateway", last4: "9876",
				gatewayId: "hare-prod", baseUrl: "https://gateway.ai.cloudflare.com/v1/acct/hare-prod/compat",
				status: .active),
		]
	]

	public func membersAndInvites(orgId: Org.ID) async throws -> MembersAndInvitesResponse {
		let role = Self.sampleOrgs.first { $0.id == orgId }?.role ?? .member
		if membersByOrg[orgId] == nil {
			membersByOrg[orgId] = [
				OrgMember(id: "mem_ada", userId: "user_stub", role: role, name: "Ada Lovelace", email: "ada@example.com"),
				OrgMember(id: "mem_grace", userId: "user_grace", role: .admin, name: "Grace Hopper", email: "grace@example.com"),
			]
		}
		let members = membersByOrg[orgId] ?? []
		let invitations = role == .member ? [] : (invitesByOrg[orgId] ?? [])
		return MembersAndInvitesResponse(
			role: role, organizationId: orgId, members: members, invitations: invitations)
	}

	public func changeMemberRole(
		orgId: Org.ID, memberId: String, role: OrgRole
	) async throws -> UpdatedMemberRoleResponse {
		_ = try await membersAndInvites(orgId: orgId)
		guard var members = membersByOrg[orgId],
			let index = members.firstIndex(where: { $0.id == memberId })
		else {
			throw APIError.server(status: 404, error: "NOT_FOUND", message: "Member not found.")
		}
		let current = members[index]
		members[index] = OrgMember(
			id: current.id, userId: current.userId, role: role, name: current.name,
			email: current.email, image: current.image)
		membersByOrg[orgId] = members
		return UpdatedMemberRoleResponse(id: memberId, role: role)
	}

	public func removeMember(orgId: Org.ID, memberId: String) async throws -> RemovedMemberResponse {
		_ = try await membersAndInvites(orgId: orgId)
		guard var members = membersByOrg[orgId],
			let index = members.firstIndex(where: { $0.id == memberId })
		else {
			throw APIError.server(status: 404, error: "NOT_FOUND", message: "Member not found.")
		}
		members.remove(at: index)
		membersByOrg[orgId] = members
		return RemovedMemberResponse(id: memberId)
	}

	public func leaveOrganization(orgId: Org.ID) async throws -> LeaveOrganizationResponse {
		leftOrgs.insert(orgId)
		membersByOrg[orgId] = nil
		return LeaveOrganizationResponse(organizationId: orgId)
	}

	public func createInviteLink(orgId: Org.ID) async throws -> CreatedInviteResponse {
		let role = Self.sampleOrgs.first { $0.id == orgId }?.role ?? .member
		guard role != .member else {
			throw APIError.server(status: 403, error: "FORBIDDEN", message: "Only owners and admins can create invites.")
		}
		let id = "inv_\(UUID().uuidString.prefix(8))"
		let expiresAt = "2027-01-02T00:00:00.000Z"
		invitesByOrg[orgId, default: []].append(OrgInvitation(id: id, role: .member, expiresAt: expiresAt))
		return CreatedInviteResponse(id: id, organizationId: orgId, role: .member, status: "pending", expiresAt: expiresAt)
	}

	public func revokeInvite(orgId: Org.ID, invitationId: String) async throws -> RevokedInviteResponse {
		invitesByOrg[orgId]?.removeAll { $0.id == invitationId }
		return RevokedInviteResponse(id: invitationId, status: "canceled")
	}

	public func acceptInvite(invitationId: String) async throws -> AcceptedInviteResponse {
		let trimmed = invitationId.trimmingCharacters(in: .whitespacesAndNewlines)
		if trimmed == "expired" {
			throw APIError.server(status: 400, error: "BAD_REQUEST", message: "This invitation has expired.")
		}
		if trimmed == "revoked" {
			throw APIError.server(status: 400, error: "BAD_REQUEST", message: "This invitation has been revoked.")
		}
		let orgId = "org_invited_\(trimmed)"
		if !joinedOrgs.contains(where: { $0.id == orgId }),
			!Self.sampleOrgs.contains(where: { $0.id == orgId })
		{
			joinedOrgs.append(Org(id: orgId, name: "Invited Workspace", slug: "invited-\(trimmed)", role: .member))
		}
		leftOrgs.remove(orgId)
		return AcceptedInviteResponse(organizationId: orgId, role: .member)
	}

	public func usageSummary(orgId: Org.ID, detectedTimezone: String?) async throws -> UsageSummary {
		let role = Self.sampleOrgs.first { $0.id == orgId }?.role ?? .member
		let tz = timezoneByOrg[orgId] ?? detectedTimezone ?? "UTC"
		let isPersonal = orgId == "org_personal"
		return UsageSummary(
			organizationId: orgId,
			mode: .hosted,
			balanceMicroUsd: isPersonal ? 12_450_000 : 4_200_000,
			dailyCapMicroUsd: isPersonal ? 5_000_000 : nil,
			markupBps: 10_000,
			voiceEnabled: true,
			status: .active,
			timezone: tz,
			canManageTimezone: role != .member,
			todayStartMs: 1_766_707_200_000,
			todayOrgSpendMicroUsd: isPersonal ? 185_000 : 0,
			todayByAgent: isPersonal
				? [
					.init(agentId: "agent_assistant", agentName: "Assistant", spendMicroUsd: 140_000),
					.init(agentId: "agent_notes", agentName: "Notes", spendMicroUsd: 45_000),
				]
				: []
		)
	}

	public func setOrgTimezone(orgId: Org.ID, timezone: String) async throws -> SetOrgTimezoneResponse {
		timezoneByOrg[orgId] = timezone
		return SetOrgTimezoneResponse(timezone: timezone)
	}

	public func dailySpend(orgId: Org.ID, days: Int) async throws -> DailySpendResponse {
		let tz = timezoneByOrg[orgId] ?? "UTC"
		let isPersonal = orgId == "org_personal"
		return DailySpendResponse(
			timeZone: tz,
			days: [
				.init(date: "2026-12-24", spendMicroUsd: isPersonal ? 320_000 : 0),
				.init(date: "2026-12-25", spendMicroUsd: isPersonal ? 210_000 : 0),
				.init(date: "2026-12-26", spendMicroUsd: isPersonal ? 185_000 : 0),
			],
			turnsToday: isPersonal ? 12 : 0
		)
	}

	public func ledgerEntries(orgId: Org.ID, page: Int, pageSize: Int) async throws -> LedgerEntriesResponse {
		let isPersonal = orgId == "org_personal"
		let items: [LedgerEntry] = isPersonal
			? [
				LedgerEntry(
					id: "led_1", kind: .charge, microUsd: -140_000, baseMicroUsd: 140_000,
					ref: "turn:1", agentId: "agent_assistant", agentName: "Assistant",
					meter: "chat", model: "@cf/moonshotai/kimi-k2.6", credential: "credits",
					at: 1_766_750_000_000),
				LedgerEntry(
					id: "led_2", kind: .grant, microUsd: 10_000_000, baseMicroUsd: nil,
					ref: "grant:welcome", at: 1_766_600_000_000),
			]
			: []
		return LedgerEntriesResponse(items: items, total: items.count, page: page, pageSize: pageSize)
	}

	public func providerKeys(orgId: Org.ID) async throws -> [OrgProviderKey] {
		keysByOrg[orgId] ?? []
	}

	public func addProviderKey(
		orgId: Org.ID, provider: String, input: OrgProviderKeyInput
	) async throws -> OrgProviderKey {
		let secret = input.apiKey ?? input.gatewayToken ?? "0000"
		let last4 = String(secret.suffix(4))
		let key = OrgProviderKey(
			id: "key_\(provider)", organizationId: orgId, provider: provider, last4: last4,
			gatewayId: input.gatewayId, baseUrl: input.baseUrl, status: .active)
		var list = keysByOrg[orgId] ?? []
		list.removeAll { $0.provider == provider }
		list.append(key)
		keysByOrg[orgId] = list
		return key
	}

	public func rotateProviderKey(
		orgId: Org.ID, provider: String, input: OrgProviderKeyInput
	) async throws -> OrgProviderKey {
		let secret = input.apiKey ?? input.gatewayToken ?? "0000"
		let last4 = String(secret.suffix(4))
		var list = keysByOrg[orgId] ?? []
		let existing = list.first { $0.provider == provider }
		let updated = OrgProviderKey(
			id: existing?.id ?? "key_\(provider)", organizationId: orgId, provider: provider, last4: last4,
			gatewayId: input.gatewayId ?? existing?.gatewayId, baseUrl: input.baseUrl ?? existing?.baseUrl,
			status: .active, rotatedAt: "2026-12-26T12:00:00.000Z")
		list.removeAll { $0.provider == provider }
		list.append(updated)
		keysByOrg[orgId] = list
		return updated
	}

	public func testProviderKey(orgId: Org.ID, provider: String) async throws -> TestOrgProviderKeyResult {
		TestOrgProviderKeyResult(ok: true)
	}

	public func checkProviderConnection(
		orgId: Org.ID, provider: String, input: OrgProviderKeyInput
	) async throws -> TestOrgProviderKeyResult {
		TestOrgProviderKeyResult(ok: true)
	}

	public func providerModels(orgId: Org.ID, provider: String) async throws -> OrgProviderModelsResponse {
		OrgProviderModelsResponse(models: [.init(id: "\(provider)/default", label: "Default")])
	}

	public func deleteProviderKey(orgId: Org.ID, provider: String) async throws -> DeleteOrgProviderKeyResponse {
		let before = keysByOrg[orgId]?.count ?? 0
		keysByOrg[orgId]?.removeAll { $0.provider == provider }
		let after = keysByOrg[orgId]?.count ?? 0
		return DeleteOrgProviderKeyResponse(provider: provider, deleted: after < before)
	}

	// MARK: - APNs Push Devices & Notification Preferences

	public func pushDevices() async throws -> [PushDevice] { stubPushDevices }

	public func registerPushDevice(
		token: String, platform: PushDevice.Platform
	) async throws -> PushDevice {
		if let index = stubPushDevices.firstIndex(where: { $0.token == token }) {
			let refreshed = PushDevice(
				id: stubPushDevices[index].id, token: token, platform: platform,
				createdAt: stubPushDevices[index].createdAt, updatedAt: stubTimestamp)
			stubPushDevices[index] = refreshed
			return refreshed
		}
		let device = PushDevice(
			id: "pd_stub_\(nextPushDeviceNumber)", token: token, platform: platform,
			createdAt: stubTimestamp, updatedAt: stubTimestamp)
		nextPushDeviceNumber += 1
		stubPushDevices.append(device)
		return device
	}

	public func unregisterPushDevice(token: String) async throws -> DeletePushDeviceResponse {
		let before = stubPushDevices.count
		stubPushDevices.removeAll { $0.token == token }
		return DeletePushDeviceResponse(deleted: stubPushDevices.count < before)
	}

	public func notificationPreferences() async throws -> NotificationPreferences {
		stubNotificationPreferences
	}

	public func updateNotificationPreferences(
		_ preferences: NotificationPreferences
	) async throws -> NotificationPreferences {
		stubNotificationPreferences = preferences
		return preferences
	}

	public func updateNotificationPreferences(
		_ update: NotificationPreferencesUpdate
	) async throws -> NotificationPreferences {
		stubNotificationPreferences = stubNotificationPreferences.setting(
			runCompleted: update.runCompleted,
			approvalRequired: update.approvalRequired,
			scheduledTaskFailed: update.scheduledTaskFailed,
			quietHoursEnabled: update.quietHoursEnabled)
		return stubNotificationPreferences
	}
}

/// A socket that answers every message with a short canned reply, for previews. It also answers the memory
/// and MCP callables; any other call goes unanswered.
public actor StubChatSocket: ChatSocket {
	private var inbox: [String] = []
	private var waiter: CheckedContinuation<String, any Error>?
	private var closed = false
	private var memory = ""
	private var mcpServers: [McpServerStatus]

	/// Whether the next reply fails, as a provider error does. Only the first one can.
	private var nextReplyFails: Bool

	public init(mcpServers: [McpServerStatus] = [], firstReplyFails: Bool = false, thread: [UIMessage] = []) {
		self.mcpServers = mcpServers
		nextReplyFails = firstReplyFails
		inbox = [
			#"{"type":"cf_agent_identity","name":"stub","agent":"hare-chat"}"#,
			JSONValue.object(["type": "cf_agent_chat_messages", "messages": .array(thread.map(\.json))]).jsonString,
		]
	}

	public func send(_ text: String) async throws {
		guard let frame = JSONValue.parse(text), let id = frame["id"] else { return }
		if frame["type"] == "rpc" {
			answer(id: id, method: frame["method"]?.string ?? "", argument: frame["args"]?.array?.first?.string ?? "")
			return
		}
		guard frame["type"] == "cf_agent_use_chat_request" else { return }
		if nextReplyFails {
			nextReplyFails = false
			deliver(JSONValue.object([
				"type": "cf_agent_use_chat_response", "id": id, "body": "The stub model failed.", "error": true, "done": true,
			]).jsonString)
			return
		}
		let chunks: [JSONValue] = [
			["type": "start", "messageId": .string(UUID().uuidString)], ["type": "start-step"],
			["type": "text-start", "id": "t"], ["type": "text-delta", "id": "t", "delta": "Hello from the **stub** agent."],
			["type": "text-end", "id": "t"], ["type": "finish-step"], ["type": "finish", "finishReason": "stop"],
		]
		for chunk in chunks {
			deliver(JSONValue.object(["type": "cf_agent_use_chat_response", "id": id, "body": .string(chunk.jsonString), "done": false]).jsonString)
		}
		deliver(JSONValue.object(["type": "cf_agent_use_chat_response", "id": id, "body": "", "done": true]).jsonString)
	}

	private func answer(id: JSONValue, method: String, argument: String) {
		switch method {
		case "getMemory":
			reply(to: id, with: .string(memory))
		case "setMemory":
			memory = argument
			reply(to: id, with: .string(memory))
		case "getMcpStatus":
			reply(to: id, with: .array(mcpServers.map(Self.json)))
		case "getSubAgentMcpStatus":
			reply(to: id, with: .array([]))
		case "getElicitations":
			reply(to: id, with: .array([]))
		case "stopReply":
			reply(to: id, with: .bool(true))
		case "pendingExecutions":
			reply(to: id, with: .array([]))
		case "connectMcpServer":
			// Retrying the failed server works; restarting any other one fails, so both outcomes can be shown.
			guard let index = mcpServers.firstIndex(where: { $0.name == argument }), mcpServers[index].state == .failed else {
				deliver(JSONValue.object([
					"type": "rpc", "id": id, "success": false, "error": "The server did not answer.",
				]).jsonString)
				return
			}
			let connected = McpServerStatus(name: argument, url: mcpServers[index].url, state: .ready)
			mcpServers[index] = connected
			reply(to: id, with: Self.json(connected))
		default:
			break
		}
	}

	private func reply(to id: JSONValue, with result: JSONValue) {
		deliver(JSONValue.object(["type": "rpc", "id": id, "success": true, "done": true, "result": result]).jsonString)
	}

	private static func json(_ status: McpServerStatus) -> JSONValue {
		[
			"name": .string(status.name), "url": .string(status.url), "state": .string(status.state.rawValue),
			"authUrl": status.authUrl.map { JSONValue.string($0) } ?? .null,
			"error": status.error.map { JSONValue.string($0) } ?? .null,
		]
	}

	public func receive() async throws -> String {
		if !inbox.isEmpty { return inbox.removeFirst() }
		if closed { throw URLError(.networkConnectionLost) }
		return try await withCheckedThrowingContinuation { waiter = $0 }
	}

	public nonisolated func close() {
		Task { await shut() }
	}

	private func shut() {
		closed = true
		waiter?.resume(throwing: URLError(.networkConnectionLost))
		waiter = nil
	}

	private func deliver(_ text: String) {
		if let waiter {
			self.waiter = nil
			waiter.resume(returning: text)
		} else {
			inbox.append(text)
		}
	}
}
