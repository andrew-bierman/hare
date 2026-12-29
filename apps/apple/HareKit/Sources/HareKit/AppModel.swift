import Foundation
import Observation

/// App state behind the split view: sign-in, orgs, the selected org's agents, and the selected agent.
@MainActor
@Observable
public final class AppModel {
	public private(set) var isSignedIn = false
	public private(set) var isSigningIn = false
	public private(set) var isDemoMode = false
	public private(set) var orgs: [Org] = []
	/// The signed-in user, for the Account screen; nil until loaded.
	public private(set) var user: Me.User?
	public private(set) var agents: [Agent] = []
	public var selectedOrgID: Org.ID? {
		didSet {
			// The old org's agents must not show under the new one while its own load.
			guard selectedOrgID != oldValue else { return }
			hydrateOrgFromCache(selectedOrgID)
		}
	}
	public struct ActiveCall: Identifiable {
		public let agent: Agent
		public let session: VoiceSession
		public var id: VoiceSession.ID { session.id }
	}

	public var selectedAgentID: Agent.ID?
	public var errorMessage: String?
	/// Active voice call, owned by the app model so dismissing the call sheet, switching views,
	/// folding iPhone Duo, or locking the screen keeps the call running until explicitly ended.
	public private(set) var activeCall: ActiveCall?
	public var isCallSheetPresented = false
	/// OAuth apps authorized by the signed-in account (`GET /api/v1/me/connected-apps`).
	public private(set) var connectedApps: [ConnectedOAuthApp] = []
	public private(set) var hasLoadedConnectedApps = false
	public private(set) var connectedAppsError: String?
	/// Sign-in methods linked to the signed-in account (`GET /api/v1/me/linked-accounts`).
	public private(set) var linkedAccounts: [LinkedAccount] = []
	public private(set) var hasLoadedLinkedAccounts = false
	public private(set) var linkedAccountsError: String?
	/// Invitation ID captured from an incoming `hare://invite/<id>` or universal invite URL.
	/// Preserved across sign-in so an invite tapped while signed out can be accepted once signed in.
	public var pendingInviteID: String?

	/// How far back Home looks, and how often it rereads activity while a run is live.
	public static let activityDays = 7
	public static let activityPollInterval: Duration = .seconds(10)

	/// Polls live activity with exponential backoff on consecutive failures while the task stays active.
	public func pollLiveActivity(
		baseInterval: Duration = AppModel.activityPollInterval,
		maxInterval: Duration = .seconds(60)
	) async {
		var delay = baseInterval
		while !Task.isCancelled {
			do {
				try await Task.sleep(for: delay)
			} catch {
				return
			}
			await loadActivity()
			if activityFailure == nil {
				delay = baseInterval
			} else {
				delay = min(delay * 2, maxInterval)
			}
		}
	}

	/// Something loaded for one org, so it is never shown for another.
	private struct Loaded<Value> {
		let orgID: Org.ID?
		let value: Value
	}

	private var loadedActivity: Loaded<Activity>?
	private var failedActivity: Loaded<ActivityFailure>?
	private var loadedMembers: Loaded<MembersAndInvitesResponse>?
	private var failedMembers: Loaded<String>?
	private var loadedUsageSummary: Loaded<UsageSummary>?
	private var loadedDailySpend: Loaded<DailySpendResponse>?
	private var loadedLedger: Loaded<LedgerEntriesResponse>?
	private var failedUsage: Loaded<String>?
	private var loadedProviderKeys: Loaded<[OrgProviderKey]>?
	private var failedProviderKeys: Loaded<String>?
	/// Numbers activity requests, so a slow older response can't replace a newer one.
	private var activityRequest = 0
	private var latestActivityResponse = 0
	/// The org whose agents have loaded, or failed to.
	private var settledAgents: Loaded<Void>?

	/// In-memory cache of downloaded attachment bytes keyed by URL string, bounded and cleared on sign-out.
	private var attachmentCache: [String: (data: Data, contentType: String?)] = [:]
	private var attachmentCacheOrder: [String] = []
	private static let maxCachedAttachments = 32

	public private(set) var client: any HareClient
	private let liveClient: any HareClient
	private let liveCache: any LocalCache
	private var cache: any LocalCache { isDemoMode ? NoOpLocalCache() : liveCache }
	/// Bumped on sign-out, so a load that started before it drops its result.
	private var session = 0

	public init(
		client: any HareClient,
		webURL: URL = URL(string: "https://hare.biermancollective.com")!,
		cache: any LocalCache = NoOpLocalCache()
	) {
		self.client = client
		self.liveClient = client
		self.liveCache = cache
		self.webURL = webURL
		Task { @MainActor [weak self] in
			await self?.registerSessionInvalidationHandler()
		}
	}

	private func registerSessionInvalidationHandler() async {
		await liveClient.setSessionInvalidatedHandler { [weak self] in
			Task { @MainActor [weak self] in
				self?.handleSessionInvalidated()
			}
		}
	}

	/// Transitions cleanly back to the sign-in screen when the live session is invalidated.
	public func handleSessionInvalidated() {
		guard isSignedIn, !isDemoMode else { return }
		clear()
	}

	private func performAuthenticated<T>(_ operation: () async throws -> T) async throws -> T {
		do {
			return try await operation()
		} catch {
			if error as? SignInError == .notSignedIn {
				clear()
			}
			throw error
		}
	}

	/// Loads sign-in methods linked to the signed-in user (`GET /api/v1/me/linked-accounts`).
	public func loadLinkedAccounts() async {
		guard isSignedIn else { return }
		let session = session
		linkedAccountsError = nil
		do {
			let accounts = try await client.linkedAccounts()
			guard isSignedIn, session == self.session else { return }
			linkedAccounts = accounts
			hasLoadedLinkedAccounts = true
			linkedAccountsError = nil
		} catch {
			guard isSignedIn, session == self.session, !Self.isCancellation(error) else { return }
			if error as? SignInError == .notSignedIn {
				clear()
				return
			}
			linkedAccountsError = error.localizedDescription
		}
	}

	/// Unlinks a sign-in method from the signed-in user (`DELETE /api/v1/me/linked-accounts/:accountId`).
	public func unlinkAccount(accountId: String) async throws {
		let session = session
		do {
			_ = try await client.unlinkAccount(accountId: accountId)
			guard isSignedIn, session == self.session else { return }
			linkedAccounts.removeAll { $0.id == accountId }
			hasLoadedLinkedAccounts = true
		} catch {
			if error as? SignInError == .notSignedIn {
				clear()
			}
			throw error
		}
	}

	public var selectedAgent: Agent? {
		agents.first { $0.id == selectedAgentID }
	}

	public var selectedOrg: Org? {
		orgs.first { $0.id == selectedOrgID }
	}

	/// Whether the signed-in user is a platform admin (`/api/v1/admin/me`).
	public private(set) var isPlatformAdmin = false

	/// The web app, for what `/api/v1` doesn't serve yet (members, usage).
	public let webURL: URL

	/// Whether the selected org's agents (or the orgs themselves) are still on their way for the first time.
	public var isLoadingAgents: Bool {
		guard let settledAgents else { return true }
		return settledAgents.orgID != selectedOrgID
	}

	/// The selected org's activity; nil until it loads.
	public var activity: Activity? {
		loadedActivity.flatMap { $0.orgID == selectedOrgID ? $0.value : nil }
	}

	/// Why the selected org's last activity load failed; nil once one succeeds.
	public var activityFailure: ActivityFailure? {
		failedActivity.flatMap { $0.orgID == selectedOrgID ? $0.value : nil }
	}

	/// The selected org's members and pending invitations; nil until loaded.
	public var membersData: MembersAndInvitesResponse? {
		loadedMembers.flatMap { $0.orgID == selectedOrgID ? $0.value : nil }
	}

	/// Error message from the selected org's last members load, if any.
	public var membersError: String? {
		failedMembers.flatMap { $0.orgID == selectedOrgID ? $0.value : nil }
	}

	/// The selected org's usage summary; nil until loaded.
	public var usageSummary: UsageSummary? {
		loadedUsageSummary.flatMap { $0.orgID == selectedOrgID ? $0.value : nil }
	}

	/// The selected org's daily spend; nil until loaded.
	public var dailySpend: DailySpendResponse? {
		loadedDailySpend.flatMap { $0.orgID == selectedOrgID ? $0.value : nil }
	}

	/// The selected org's ledger entries; nil until loaded.
	public var ledgerEntries: LedgerEntriesResponse? {
		loadedLedger.flatMap { $0.orgID == selectedOrgID ? $0.value : nil }
	}

	/// Error message from the selected org's last usage load, if any.
	public var usageError: String? {
		failedUsage.flatMap { $0.orgID == selectedOrgID ? $0.value : nil }
	}

	/// The selected org's BYOK provider keys.
	public var providerKeys: [OrgProviderKey] {
		loadedProviderKeys.flatMap { $0.orgID == selectedOrgID ? $0.value : nil } ?? []
	}

	/// Error message from the selected org's last provider keys load, if any.
	public var providerKeysError: String? {
		failedProviderKeys.flatMap { $0.orgID == selectedOrgID ? $0.value : nil }
	}

	/// Invite URL for an invitation id on the configured web origin.
	public func inviteURL(for invitationId: String) -> URL {
		webURL.appending(path: "invite").appending(path: invitationId)
	}

	/// Handles an incoming custom-scheme or universal link, queuing invite links for confirmation.
	@discardableResult
	public func handleIncomingURL(_ url: URL) -> Bool {
		guard let invitationId = InviteDeepLink.invitationID(from: url) else { return false }
		pendingInviteID = invitationId
		return true
	}

	/// Loads OAuth applications authorized for the signed-in user (`GET /api/v1/me/connected-apps`).
	public func loadConnectedApps() async {
		guard isSignedIn else { return }
		let session = session
		connectedAppsError = nil
		do {
			let apps = try await client.connectedApps()
			guard isSignedIn, session == self.session else { return }
			connectedApps = apps
			hasLoadedConnectedApps = true
			connectedAppsError = nil
		} catch {
			guard isSignedIn, session == self.session, !Self.isCancellation(error) else { return }
			if error as? SignInError == .notSignedIn {
				clear()
				return
			}
			connectedAppsError = error.localizedDescription
		}
	}

	/// Revokes a connected OAuth application (`DELETE /api/v1/me/connected-apps/:consentId`).
	public func revokeConnectedApp(consentId: String) async throws {
		let session = session
		do {
			_ = try await client.revokeConnectedApp(consentId: consentId)
			guard isSignedIn, session == self.session else { return }
			connectedApps.removeAll { $0.consentId == consentId }
			hasLoadedConnectedApps = true
		} catch {
			if error as? SignInError == .notSignedIn {
				clear()
			}
			throw error
		}
	}

	/// Loads sign-in methods linked to the signed-in user (`GET /api/v1/me/linked-accounts`).
	public func loadLinkedAccounts() async {
		guard isSignedIn else { return }
		let session = session
		linkedAccountsError = nil
		do {
			let accounts = try await client.linkedAccounts()
			guard isSignedIn, session == self.session else { return }
			linkedAccounts = accounts
			hasLoadedLinkedAccounts = true
			linkedAccountsError = nil
		} catch {
			guard isSignedIn, session == self.session, !Self.isCancellation(error) else { return }
			if error as? SignInError == .notSignedIn {
				clear()
				return
			}
			linkedAccountsError = error.localizedDescription
		}
	}

	/// Unlinks a sign-in method from the signed-in user (`DELETE /api/v1/me/linked-accounts/:accountId`).
	public func unlinkAccount(accountId: String) async throws {
		let session = session
		do {
			_ = try await client.unlinkAccount(accountId: accountId)
			guard isSignedIn, session == self.session else { return }
			linkedAccounts.removeAll { $0.id == accountId }
			hasLoadedLinkedAccounts = true
		} catch {
			if error as? SignInError == .notSignedIn {
				clear()
			}
			throw error
		}
	}

	/// Accepts an organization invite link (`POST /api/v1/invites/:invitationId/accept`), refreshes orgs,
	/// and switches to the joined organization.
	@discardableResult
	public func acceptInvite(invitationId: String) async throws -> AcceptedInviteResponse {
		let session = session
		do {
			let accepted = try await client.acceptInvite(invitationId: invitationId)
			guard isSignedIn, session == self.session else { return accepted }
			if pendingInviteID == invitationId {
				pendingInviteID = nil
			}
			await loadOrgs()
			if orgs.contains(where: { $0.id == accepted.organizationId }) {
				selectedOrgID = accepted.organizationId
			}
			return accepted
		} catch {
			if error as? SignInError == .notSignedIn {
				clear()
			}
			throw error
		}
	}

	/// Loads sign-in methods linked to the signed-in user (`GET /api/v1/me/linked-accounts`).
	public func loadLinkedAccounts() async {
		guard isSignedIn else { return }
		let session = session
		linkedAccountsError = nil
		do {
			let accounts = try await client.linkedAccounts()
			guard isSignedIn, session == self.session else { return }
			linkedAccounts = accounts
			hasLoadedLinkedAccounts = true
			linkedAccountsError = nil
		} catch {
			guard isSignedIn, session == self.session, !Self.isCancellation(error) else { return }
			if error as? SignInError == .notSignedIn {
				clear()
				return
			}
			linkedAccountsError = error.localizedDescription
		}
	}

	/// Unlinks a sign-in method from the signed-in user (`DELETE /api/v1/me/linked-accounts/:accountId`).
	public func unlinkAccount(accountId: String) async throws {
		let session = session
		do {
			_ = try await client.unlinkAccount(accountId: accountId)
			guard isSignedIn, session == self.session else { return }
			linkedAccounts.removeAll { $0.id == accountId }
			hasLoadedLinkedAccounts = true
		} catch {
			if error as? SignInError == .notSignedIn {
				clear()
			}
			throw error
		}
	}

	/// Pull to refresh: orgs with the selected org's agents, then its activity and the user.
	public func refresh() async {
		await loadOrgs()
		async let activity: Void = loadActivity()
		await loadUser()
		await activity
	}

	/// Loads the selected org's activity. A failure is kept for Home to show in place: an older server has no
	/// such endpoint, and everything else still works without it.
	public func loadActivity() async {
		guard isSignedIn, let orgID = selectedOrgID else { return }
		let session = session
		activityRequest += 1
		let request = activityRequest
		func isCurrent() -> Bool {
			isSignedIn && session == self.session && selectedOrgID == orgID && request > latestActivityResponse
		}
		do {
			let activity = try await client.activity(orgId: orgID, days: Self.activityDays)
			guard isCurrent() else { return }
			latestActivityResponse = request
			loadedActivity = Loaded(orgID: orgID, value: activity)
			failedActivity = nil
			cache.save(activity, for: .activity(orgID: orgID))
		} catch {
			guard isCurrent(), !Self.isCancellation(error) else { return }
			if error as? SignInError == .notSignedIn {
				handle(error, session: session)
				return
			}
			latestActivityResponse = request
			failedActivity = Loaded(orgID: orgID, value: ActivityFailure(error))
		}
	}

	public func loadUser() async {
		let session = session
		do {
			let user = try await client.currentUser()
			guard isSignedIn, session == self.session else { return }
			if let user {
				if let cachedUser = cache.load(Me.User.self, for: .user), cachedUser.id != user.id {
					cache.clearAll()
					if !orgs.isEmpty { cache.save(orgs, for: .orgs) }
					if let selectedOrgID {
						cache.save(selectedOrgID, for: .selectedOrgID)
						if !agents.isEmpty { cache.save(agents, for: .agents(orgID: selectedOrgID)) }
					}
				}
				cache.save(user, for: .user)
			} else {
				cache.remove(for: .user)
			}
			self.user = user
		} catch {
			handle(error, session: session)
		}
	}

	/// A chat session with an agent in the selected org; it opens its socket when run.
	public func chatSession(for agent: Agent) -> ChatSession? {
		guard let orgID = selectedOrgID else { return nil }
		let client = client
		let cache = cache
		return ChatSession(
			agentID: agent.id, orgID: orgID, cache: cache,
			connector: { [weak self] in
				do {
					return try await client.openChat(orgId: orgID, agentId: agent.id)
				} catch {
					if error as? SignInError == .notSignedIn {
						Task { @MainActor [weak self] in self?.handleSessionInvalidated() }
					}
					throw error
				}
			},
			uploader: { [weak self] filename, mediaType, data in
				do {
					return try await client.uploadFile(
						orgId: orgID, agentId: agent.id, filename: filename, mediaType: mediaType, data: data)
				} catch {
					if error as? SignInError == .notSignedIn {
						Task { @MainActor [weak self] in self?.handleSessionInvalidated() }
					}
					throw error
				}
			}
		)
	}

	/// Downloads a file attachment using the authenticated API client, caching small downloads in memory.
	public func downloadAttachment(urlString: String) async throws -> (data: Data, contentType: String?) {
		if let cached = attachmentCache[urlString] {
			return cached
		}
		if let decoded = AttachmentLimits.decodeDataURL(urlString) {
			return (decoded.data, decoded.mediaType)
		}
		guard let url = URL(string: urlString) else {
			throw AttachmentError.invalidURL
		}
		let result = try await performAuthenticated { try await client.downloadFile(url: url) }
		if result.data.count <= 4 * 1024 * 1024 {
			if attachmentCache[urlString] == nil {
				attachmentCacheOrder.append(urlString)
				if attachmentCacheOrder.count > Self.maxCachedAttachments {
					let evicted = attachmentCacheOrder.removeFirst()
					attachmentCache.removeValue(forKey: evicted)
				}
			}
			attachmentCache[urlString] = result
		}
		return result
	}

	/// A voice call with an agent in the selected org; it opens its socket when called.
	public func voiceSession(for agent: Agent, allowBargeIn: Bool = false) -> VoiceSession? {
		guard let orgID = selectedOrgID else { return nil }
		let client = client
		return VoiceSession(
			connector: { [weak self] in
				do {
					return try await client.openVoice(orgId: orgID, agentId: agent.id)
				} catch {
					if error as? SignInError == .notSignedIn {
						Task { @MainActor [weak self] in self?.handleSessionInvalidated() }
					}
					throw error
				}
			},
			allowBargeIn: allowBargeIn
		)
	}

	/// Starts a voice call with `agent`, or reopens the call sheet if that call is already active.
	public func startCall(with agent: Agent, allowBargeIn: Bool = false) {
		if let active = activeCall, active.session.phase != .idle {
			if active.agent.id == agent.id {
				isCallSheetPresented = true
				return
			}
			active.session.hangUp()
		}
		guard let voice = voiceSession(for: agent, allowBargeIn: allowBargeIn) else { return }
		activeCall = ActiveCall(agent: agent, session: voice)
		isCallSheetPresented = true
		Task { await voice.call() }
	}

	/// Minimizes the call sheet without hanging up an active call.
	public func dismissCallSheet() {
		isCallSheetPresented = false
		if activeCall?.session.phase == .idle {
			activeCall = nil
		}
	}

	/// Explicitly ends the active voice call and clears it.
	public func endActiveCall() {
		activeCall?.session.hangUp()
		isCallSheetPresented = false
		activeCall = nil
	}

	/// Reports a message in the chat with `conversationId` for moderation review.
	public func reportMessage(
		conversationId: Agent.ID, messageId: String, reason: String = "other", details: String? = nil
	) async throws {
		_ = try await performAuthenticated {
			try await client.reportMessage(
				conversationId: conversationId, messageId: messageId, reason: reason, details: details)
		}
	}

	// MARK: - Members & Invites

	public func loadMembers() async {
		guard isSignedIn, let orgID = selectedOrgID else { return }
		let session = session
		do {
			let data = try await client.membersAndInvites(orgId: orgID)
			guard isSignedIn, session == self.session, selectedOrgID == orgID else { return }
			loadedMembers = Loaded(orgID: orgID, value: data)
			failedMembers = nil
		} catch {
			guard session == self.session, !Self.isCancellation(error) else { return }
			if error as? SignInError == .notSignedIn {
				clear()
				return
			}
			guard selectedOrgID == orgID else { return }
			failedMembers = Loaded(orgID: orgID, value: error.localizedDescription)
		}
	}

	public func createInviteLink() async throws -> CreatedInviteResponse {
		guard let orgID = selectedOrgID else { throw SignInError.notSignedIn }
		let created = try await performAuthenticated { try await client.createInviteLink(orgId: orgID) }
		await loadMembers()
		return created
	}

	public func revokeInvite(id: String) async throws {
		guard let orgID = selectedOrgID else { throw SignInError.notSignedIn }
		_ = try await performAuthenticated { try await client.revokeInvite(orgId: orgID, invitationId: id) }
		await loadMembers()
	}

	// MARK: - Usage & Ledger

	public func loadUsage(page: Int = 0, pageSize: Int = 25) async {
		guard isSignedIn, let orgID = selectedOrgID else { return }
		let session = session
		let detectedTimezone = TimeZone.current.identifier
		do {
			async let summaryTask = client.usageSummary(orgId: orgID, detectedTimezone: detectedTimezone)
			async let dailyTask = client.dailySpend(orgId: orgID, days: 14)
			async let ledgerTask = client.ledgerEntries(orgId: orgID, page: page, pageSize: pageSize)
			let (summary, daily, ledger) = try await (summaryTask, dailyTask, ledgerTask)
			guard isSignedIn, session == self.session, selectedOrgID == orgID else { return }
			loadedUsageSummary = Loaded(orgID: orgID, value: summary)
			loadedDailySpend = Loaded(orgID: orgID, value: daily)
			loadedLedger = Loaded(orgID: orgID, value: ledger)
			failedUsage = nil
		} catch {
			guard session == self.session, !Self.isCancellation(error) else { return }
			if error as? SignInError == .notSignedIn {
				clear()
				return
			}
			guard selectedOrgID == orgID else { return }
			failedUsage = Loaded(orgID: orgID, value: error.localizedDescription)
		}
	}

	public func checkPlatformAdmin() async {
		guard isSignedIn, !isDemoMode else {
			isPlatformAdmin = false
			return
		}
		let session = session
		let result = (try? await client.isPlatformAdmin()) ?? false
		guard isSignedIn, session == self.session else { return }
		isPlatformAdmin = result
	}

	public func setOrgTimezone(_ timezone: String) async throws {
		guard let orgID = selectedOrgID else { throw SignInError.notSignedIn }
		_ = try await performAuthenticated { try await client.setOrgTimezone(orgId: orgID, timezone: timezone) }
		await loadUsage()
	}

	// MARK: - BYOK Provider Keys

	public func loadProviderKeys() async {
		guard isSignedIn, let orgID = selectedOrgID else { return }
		let session = session
		do {
			let keys = try await client.providerKeys(orgId: orgID)
			guard isSignedIn, session == self.session, selectedOrgID == orgID else { return }
			loadedProviderKeys = Loaded(orgID: orgID, value: keys)
			failedProviderKeys = nil
		} catch {
			guard session == self.session, !Self.isCancellation(error) else { return }
			if error as? SignInError == .notSignedIn {
				clear()
				return
			}
			guard selectedOrgID == orgID else { return }
			failedProviderKeys = Loaded(orgID: orgID, value: error.localizedDescription)
		}
	}

	public func addProviderKey(provider: String, input: OrgProviderKeyInput) async throws -> OrgProviderKey {
		guard let orgID = selectedOrgID else { throw SignInError.notSignedIn }
		let saved = try await performAuthenticated {
			try await client.addProviderKey(orgId: orgID, provider: provider, input: input)
		}
		await loadProviderKeys()
		return saved
	}

	public func rotateProviderKey(provider: String, input: OrgProviderKeyInput) async throws -> OrgProviderKey {
		guard let orgID = selectedOrgID else { throw SignInError.notSignedIn }
		let updated = try await performAuthenticated {
			try await client.rotateProviderKey(orgId: orgID, provider: provider, input: input)
		}
		await loadProviderKeys()
		return updated
	}

	public func testProviderKey(provider: String) async throws -> TestOrgProviderKeyResult {
		guard let orgID = selectedOrgID else { throw SignInError.notSignedIn }
		let result = try await performAuthenticated {
			try await client.testProviderKey(orgId: orgID, provider: provider)
		}
		await loadProviderKeys()
		return result
	}

	public func checkProviderConnection(provider: String, input: OrgProviderKeyInput) async throws -> TestOrgProviderKeyResult {
		guard let orgID = selectedOrgID else { throw SignInError.notSignedIn }
		return try await performAuthenticated {
			try await client.checkProviderConnection(orgId: orgID, provider: provider, input: input)
		}
	}

	public func deleteProviderKey(provider: String) async throws {
		guard let orgID = selectedOrgID else { throw SignInError.notSignedIn }
		_ = try await performAuthenticated {
			try await client.deleteProviderKey(orgId: orgID, provider: provider)
		}
		await loadProviderKeys()
	}

	/// On launch: resume a sign-in stored in the Keychain, hydrating cached data immediately.
	public func restore() async {
		await registerSessionInvalidationHandler()
		guard !isSignedIn, await client.hasSession() else { return }
		isSignedIn = true
		hydrateLaunchFromCache()
		async let orgsTask: Void = loadOrgs()
		async let userTask: Void = loadUser()
		async let activityTask: Void = loadActivity()
		_ = await (orgsTask, userTask, activityTask)
	}

	/// GitHub sign-in through hare-web (`ASWebAuthenticationSession` via `authenticate`).
	public func signIn(using authenticate: @escaping WebAuthenticate) async {
		await runSignIn { try await client.signIn(using: authenticate) }
	}

	/// Native Sign in with Apple: the system sheet returns an identity token that hare-web verifies
	/// and exchanges for the app's bearer tokens.
	public func signInWithApple(_ credential: AppleSignInCredential) async {
		await runSignIn { try await client.signInWithApple(credential) }
	}

	/// A failure from the system Apple sheet before there is a credential to exchange.
	public func signInWithAppleFailed(_ error: any Error) {
		guard !Self.isCancellation(error) else { return }
		errorMessage = error.localizedDescription
	}

	private func runSignIn(_ operation: () async throws -> Void) async {
		await registerSessionInvalidationHandler()
		errorMessage = nil
		isSigningIn = true
		defer { isSigningIn = false }
		do {
			try await operation()
		} catch {
			if !Self.isCancellation(error) { errorMessage = error.localizedDescription }
			return
		}
		errorMessage = nil
		isSignedIn = true
		await loadOrgs()
		await loadUser()
	}

	/// Switches to an interactive local demo using `StubHareClient` without touching Keychain or credentials.
	public func enterDemoMode() async {
		clear(wipeCache: false)
		errorMessage = nil
		client = StubHareClient(
			signedIn: true,
			mcpServers: StubHareClient.sampleMcpServers,
			activity: .sample,
			thread: StubHareClient.sampleThread
		)
		isDemoMode = true
		isSignedIn = true
		await loadOrgs()
		async let activity: Void = loadActivity()
		await loadUser()
		await activity
	}

	/// Exits demo mode, clears sample state, and restores the live `HareClient` without touching stored credentials.
	public func exitDemoMode() {
		clear(wipeCache: false)
		errorMessage = nil
		isDemoMode = false
		client = liveClient
	}

	public func signOut() async {
		if isDemoMode {
			exitDemoMode()
			return
		}
		errorMessage = nil
		clear()
		await client.signOut()
	}

	/// Deletes the account on the server, then clears local state and stored credentials on success.
	/// Throws when the server refuses, keeping the session signed in, for the Account screen to show in place.
	/// An expired sign-in goes back to the sign-in screen, which says the account was not deleted.
	public func deleteAccount() async throws {
		do {
			try await client.deleteAccount()
		} catch {
			if error as? SignInError == .notSignedIn {
				clear()
				errorMessage = "Your account was not deleted because your sign-in expired. Sign in and try again."
			}
			throw error
		}
		errorMessage = nil
		clear()
		await client.signOut()
	}

	public func loadOrgs() async {
		let session = session
		do {
			let orgs = try await client.orgs()
			guard isSignedIn, session == self.session else { return }
			self.orgs = orgs
			cache.save(orgs, for: .orgs)
			if selectedOrgID == nil || !orgs.contains(where: { $0.id == selectedOrgID }) {
				selectedOrgID = orgs.first?.id
			}
			if orgs.isEmpty { settledAgents = Loaded(orgID: nil, value: ()) }
			await loadAgents()
		} catch {
			handle(error, session: session)
			settleAgents(orgID: selectedOrgID, after: error, session: session)
		}
	}

	public func loadAgents() async {
		guard let orgID = selectedOrgID else {
			agents = []
			selectedAgentID = nil
			return
		}
		let session = session
		do {
			let agents = try await client.agents(orgId: orgID)
			// A slower response for an org that is no longer selected, or from before sign-out, is stale.
			guard isSignedIn, session == self.session, selectedOrgID == orgID else { return }
			self.agents = agents
			settledAgents = Loaded(orgID: orgID, value: ())
			cache.save(agents, for: .agents(orgID: orgID))
			if !agents.contains(where: { $0.id == selectedAgentID }) { selectedAgentID = nil }
		} catch {
			handle(error, session: session)
			settleAgents(orgID: orgID, after: error, session: session)
		}
	}

	/// A failed load is over too, unless it was cancelled or is for an org no longer selected.
	private func settleAgents(orgID: Org.ID?, after error: any Error, session: Int) {
		guard isSignedIn, session == self.session, selectedOrgID == orgID, !Self.isCancellation(error) else { return }
		settledAgents = Loaded(orgID: orgID, value: ())
	}

	private func hydrateLaunchFromCache() {
		if let cachedUser = cache.load(Me.User.self, for: .user) {
			user = cachedUser
		}
		if let cachedOrgs = cache.load([Org].self, for: .orgs) {
			orgs = cachedOrgs
			let savedOrgID = cache.load(Org.ID.self, for: .selectedOrgID)
			if let savedOrgID, cachedOrgs.contains(where: { $0.id == savedOrgID }) {
				selectedOrgID = savedOrgID
			} else {
				selectedOrgID = cachedOrgs.first?.id
			}
		}
	}

	private func hydrateOrgFromCache(_ orgID: Org.ID?) {
		guard isSignedIn, let orgID else {
			agents = []
			settledAgents = nil
			return
		}
		cache.save(orgID, for: .selectedOrgID)
		if let cachedAgents = cache.load([Agent].self, for: .agents(orgID: orgID)) {
			agents = cachedAgents
			settledAgents = Loaded(orgID: orgID, value: ())
			if !cachedAgents.contains(where: { $0.id == selectedAgentID }) {
				selectedAgentID = nil
			}
		} else {
			agents = []
			settledAgents = nil
		}
		if let cachedActivity = cache.load(Activity.self, for: .activity(orgID: orgID)) {
			loadedActivity = Loaded(orgID: orgID, value: cachedActivity)
			failedActivity = nil
		}
	}

	private func clear(wipeCache: Bool = true) {
		endActiveCall()
		session += 1
		isSignedIn = false
		isPlatformAdmin = false
		if wipeCache {
			liveCache.clearAll()
		}
		orgs = []
		user = nil
		agents = []
		settledAgents = nil
		loadedActivity = nil
		failedActivity = nil
		loadedMembers = nil
		failedMembers = nil
		loadedUsageSummary = nil
		loadedDailySpend = nil
		loadedLedger = nil
		failedUsage = nil
		loadedProviderKeys = nil
		failedProviderKeys = nil
		connectedApps = []
		hasLoadedConnectedApps = false
		connectedAppsError = nil
		linkedAccounts = []
		hasLoadedLinkedAccounts = false
		linkedAccountsError = nil
		selectedOrgID = nil
		selectedAgentID = nil
		attachmentCache = [:]
		attachmentCacheOrder = []
	}

	private func handle(_ error: any Error, session: Int) {
		guard session == self.session, !Self.isCancellation(error) else { return }
		// The stored sign-in is gone or was refused: back to the sign-in screen.
		if error as? SignInError == .notSignedIn {
			clear()
			return
		}
		errorMessage = error.localizedDescription
	}

	private static func isCancellation(_ error: any Error) -> Bool {
		if error is CancellationError { return true }
		if (error as? URLError)?.code == .cancelled { return true }
		let ns = error as NSError
		// ASWebAuthenticationSessionError.canceledLogin / ASAuthorizationError.canceled
		return (ns.domain == "com.apple.AuthenticationServices.WebAuthenticationSession" && ns.code == 1)
			|| (ns.domain == "com.apple.AuthenticationServices.AuthorizationError" && ns.code == 1001)
	}
}

/// Why activity couldn't be shown.
public enum ActivityFailure: Hashable, Sendable {
	/// The server is older than the activity endpoint.
	case unsupported
	case failed

	init(_ error: any Error) {
		if case .server(status: 404, _, _)? = error as? APIError { self = .unsupported } else { self = .failed }
	}

	public var message: String {
		switch self {
		case .unsupported: "This server doesn't report activity yet."
		case .failed: "Couldn't load activity."
		}
	}
}
