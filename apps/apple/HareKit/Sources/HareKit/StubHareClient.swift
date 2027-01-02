import Foundation

/// How the stub's account deletion goes wrong.
public enum StubDeletion: String, Sendable {
	case closing, lost
}

/// Fixed data for previews and tests.
public actor StubHareClient: HareClient {
	private var signedIn: Bool
	private var stubPushDevices: [PushDevice] = []
	private var stubNotificationPreferences = NotificationPreferences.defaults
	private var nextPushDeviceNumber = 1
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
	private let deleteAccountFails: Bool
	private let appleAccessRemains: Bool
	private let deletion: StubDeletion?
	private var deletionAsked = false

	// Actor-isolated state shared across StubHareClient extensions.
	let stubTimestamp = "2026-12-28T00:00:00.000Z"
	let schema: JSONValue
	let mcpServers: [McpServerStatus]
	let stubActivity: StubActivity
	let firstReplyFails: Bool
	let thread: [UIMessage]
	let initialFrames: [JSONValue]

	var pausedAgentIDs: Set<Agent.ID> = []
	var deletedAgentIDs: Set<Agent.ID> = []
	var createdAgentsByOrg: [Org.ID: [Agent]] = [:]
	var nextAgentNumber = 1
	var skillsByAgent: [Agent.ID: [AgentSkill]] = [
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
	var nextSkillNumber = 3
	var workflowRunsByAgent: [Agent.ID: [WorkflowRunDetail]] = [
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
	var nextWorkflowRunNumber = 2
	var webhooksByAgent: [Agent.ID: AgentWebhook] = [
		"agent_assistant": AgentWebhook(
			configured: true,
			endpointId: "wh_stub_1",
			url: "https://hare.example/hooks/agents/agent_assistant/wh_stub_1",
			enabled: true,
			targetUserId: "user_stub",
			createdAt: "2026-12-28T00:00:00.000Z",
			updatedAt: "2026-12-28T00:00:00.000Z")
	]
	var nextWebhookNumber = 2
	var nextWebhookSecretNumber = 1
	var versions: [Agent.ID: (Int, JSONValue)] = [:]
	/// What the sample agents wear instead of the orb.
	let mascot: PersonaMascot?

	var joinedOrgs: [Org] = []
	var leftOrgs: Set<Org.ID> = []
	var invitesByOrg: [Org.ID: [OrgInvitation]] = [
		"org_personal": [
			OrgInvitation(id: "inv_sample_1", role: .member, expiresAt: "2027-01-01T00:00:00.000Z")
		]
	]
	var membersByOrg: [Org.ID: [OrgMember]] = [:]
	var timezoneByOrg: [Org.ID: String] = [
		"org_personal": "America/New_York",
		"org_team": "UTC",
	]
	var keysByOrg: [Org.ID: [OrgProviderKey]] = [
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

	public init(
		signedIn: Bool = false, schema: JSONValue = [:], deleteAccountFails: Bool = false, deletion: StubDeletion? = nil, appleAccessRemains: Bool = false,
		mcpServers: [McpServerStatus] = [], activity: StubActivity = .empty, firstReplyFails: Bool = false,
		thread: [UIMessage] = [], initialFrames: [JSONValue] = [], mascot: PersonaMascot? = nil
	) {
		self.mascot = mascot
		self.signedIn = signedIn
		self.schema = schema
		self.deleteAccountFails = deleteAccountFails
		self.deletion = deletion
		self.appleAccessRemains = appleAccessRemains
		self.mcpServers = mcpServers
		stubActivity = activity
		self.firstReplyFails = firstReplyFails
		self.thread = thread
		self.initialFrames = initialFrames
	}

	// MARK: - Auth & Account

	public func hasSession() async -> Bool { signedIn }
	public func signIn(using authenticate: WebAuthenticate) async throws { signedIn = true }
	public func signInWithApple(_ credential: AppleSignInCredential) async throws { signedIn = true }
	public func signOut() async { signedIn = false }

	public func deleteAccount() async throws -> Bool {
		if deleteAccountFails {
			throw APIError.server(status: 500, error: "INTERNAL", message: "Could not delete your account.")
		}
		switch deletion {
		case .closing:
			throw APIError.server(
				status: 409, error: "CONFLICT",
				message: "This account is being deleted. This can take a few days. You can sign up again once it's done.")
		case .lost:
			if deletionAsked { throw SignInError.notSignedIn }
			deletionAsked = true
			throw DeletionUnanswered(URLError(.networkConnectionLost))
		case nil:
			break
		}
		signedIn = false
		return appleAccessRemains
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
