import Foundation
import Observation

/// App state behind the split view: sign-in, orgs, the selected org's agents, and the selected agent.
@MainActor
@Observable
public final class AppModel {
	public internal(set) var isSignedIn = false
	public internal(set) var isSigningIn = false
	public internal(set) var isDemoMode = false
	public internal(set) var orgs: [Org] = []
	/// The signed-in user, for the Account screen; nil until loaded.
	public internal(set) var user: Me.User?
	public internal(set) var agents: [Agent] = []
	/// The selected org's archived agents; empty until loaded, and against a server without archiving.
	public internal(set) var archivedAgents: [Agent] = []
	/// `persona.color` by agent, for the agents whose definition has been read; see `personaColor(for:)`.
	public internal(set) var personaColors: [Agent.ID: PersonaColor] = [:]
	/// The mascot by agent, for those whose definition asks for one; see `personaMascot(for:)`.
	public internal(set) var personaMascots: [Agent.ID: PersonaMascot] = [:]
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

	public var errorMessage: String?
	/// Active voice call, owned by the app model so dismissing the call sheet, switching views,
	/// folding iPhone Duo, or locking the screen keeps the call running until explicitly ended.
	public internal(set) var activeCall: ActiveCall?
	public var isCallSheetPresented = false
	/// Set by the iOS app so calls show as phone calls; `agentName` is who the system says is on the line.
	@ObservationIgnored public var makeSystemCall: (@MainActor (_ agentName: String) -> any SystemCall)?
	/// OAuth apps authorized by the signed-in account (`GET /api/v1/me/connected-apps`).
	public internal(set) var connectedApps: [ConnectedOAuthApp] = []
	public internal(set) var hasLoadedConnectedApps = false
	public internal(set) var connectedAppsError: String?
	/// Sign-in methods linked to the signed-in account (`GET /api/v1/me/linked-accounts`).
	public internal(set) var linkedAccounts: [LinkedAccount] = []
	public internal(set) var hasLoadedLinkedAccounts = false
	public internal(set) var linkedAccountsError: String?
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
	struct Loaded<Value> {
		let orgID: Org.ID?
		let value: Value
	}

	var loadedActivity: Loaded<Activity>?
	var failedActivity: Loaded<ActivityFailure>?
	var loadedMembers: Loaded<MembersAndInvitesResponse>?
	var failedMembers: Loaded<String>?
	var loadedUsageSummary: Loaded<UsageSummary>?
	var loadedDailySpend: Loaded<DailySpendResponse>?
	var loadedLedger: Loaded<LedgerEntriesResponse>?
	var failedUsage: Loaded<String>?
	var loadedProviderKeys: Loaded<[OrgProviderKey]>?
	var failedProviderKeys: Loaded<String>?
	/// Numbers activity requests, so a slow older response can't replace a newer one.
	private var activityRequest = 0
	private var latestActivityResponse = 0
	/// The org whose agents have loaded, or failed to.
	var settledAgents: Loaded<Void>?

	/// In-memory LRU cache of downloaded attachment bytes keyed by URL string, bounded and cleared on sign-out.
	private var attachmentCache: [String: (data: Data, contentType: String?)] = [:]
	private var attachmentCacheOrder: [String] = []
	private var inFlightAttachmentDownloads: [String: Task<(data: Data, contentType: String?), any Error>] = [:]
	private static let maxCachedAttachments = 32

	public internal(set) var client: any HareClient
	let liveClient: any HareClient
	let liveCache: any LocalCache
	var cache: any LocalCache { isDemoMode ? NoOpLocalCache() : liveCache }
	/// Bumped on sign-out, so a load that started before it drops its result.
	var session = 0

	/// Whether the signed-in user is a platform admin (`/api/v1/admin/me`).
	public internal(set) var isPlatformAdmin = false

	/// The web app, for what `/api/v1` doesn't serve yet (members, usage).
	public let webURL: URL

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

	func registerSessionInvalidationHandler() async {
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

	func performAuthenticated<T>(_ operation: () async throws -> T) async throws -> T {
		do {
			return try await operation()
		} catch {
			if error as? SignInError == .notSignedIn {
				clear()
			}
			throw error
		}
	}

	public var selectedOrg: Org? {
		orgs.first { $0.id == selectedOrgID }
	}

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

	/// Pull to refresh: orgs (with the selected org's agents) and the user in parallel, then activity and usage in parallel.
	public func refresh() async {
		async let orgsTask: Void = loadOrgs()
		async let userTask: Void = loadUser()
		_ = await (orgsTask, userTask)
		async let activityTask: Void = loadActivity()
		async let usageTask: Void = loadUsage()
		_ = await (activityTask, usageTask)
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

	/// Downloads a file attachment using the authenticated API client, coalescing concurrent
	/// requests for the same URL and caching small downloads in memory with LRU eviction.
	public func downloadAttachment(urlString: String) async throws -> (data: Data, contentType: String?) {
		if let cached = attachmentCache[urlString] {
			touchAttachmentCacheKey(urlString)
			return cached
		}
		if let decoded = AttachmentLimits.decodeDataURL(urlString) {
			return (decoded.data, decoded.mediaType)
		}
		guard let url = URL(string: urlString) else {
			throw AttachmentError.invalidURL
		}
		let downloadSession = session
		let task: Task<(data: Data, contentType: String?), any Error>
		let isOwner: Bool
		if let existing = inFlightAttachmentDownloads[urlString] {
			task = existing
			isOwner = false
		} else {
			let client = client
			let created = Task<(data: Data, contentType: String?), any Error> {
				try await client.downloadFile(url: url)
			}
			inFlightAttachmentDownloads[urlString] = created
			task = created
			isOwner = true
		}
		defer {
			if isOwner, inFlightAttachmentDownloads[urlString] == task {
				inFlightAttachmentDownloads.removeValue(forKey: urlString)
			}
		}
		do {
			let result = try await task.value
			if downloadSession == self.session {
				storeAttachmentInCache(result, for: urlString)
			}
			return result
		} catch {
			if error as? SignInError == .notSignedIn {
				clear()
			}
			throw error
		}
	}

	private func touchAttachmentCacheKey(_ key: String) {
		if let idx = attachmentCacheOrder.firstIndex(of: key) {
			attachmentCacheOrder.remove(at: idx)
		}
		attachmentCacheOrder.append(key)
	}

	private func storeAttachmentInCache(_ result: (data: Data, contentType: String?), for key: String) {
		guard result.data.count <= 4 * 1024 * 1024 else { return }
		touchAttachmentCacheKey(key)
		attachmentCache[key] = result
		while attachmentCacheOrder.count > Self.maxCachedAttachments {
			let evicted = attachmentCacheOrder.removeFirst()
			attachmentCache.removeValue(forKey: evicted)
		}
	}

	/// A voice call with an agent in the selected org; it opens its socket when called.
	public func voiceSession(
		for agent: Agent, allowBargeIn: Bool = false, systemCall: (any SystemCall)? = nil
	) -> VoiceSession? {
		guard let orgID = selectedOrgID else { return nil }
		noteCall(with: agent, orgID: orgID)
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
			allowBargeIn: allowBargeIn,
			systemCall: systemCall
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
		// Demo mode has no voice, so there is no call to show the system.
		let systemCall = isDemoMode ? nil : makeSystemCall?(agent.name)
		guard let voice = voiceSession(for: agent, allowBargeIn: allowBargeIn, systemCall: systemCall) else { return }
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
			archivedAgents = []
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
			let archived = (try? await client.archivedAgents(orgId: orgID)) ?? []
			guard isSignedIn, session == self.session, selectedOrgID == orgID else { return }
			archivedAgents = archived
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

	func hydrateLaunchFromCache() {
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
		archivedAgents = []
		guard isSignedIn, let orgID else {
			agents = []
			settledAgents = nil
			return
		}
		cache.save(orgID, for: .selectedOrgID)
		if let cachedAgents = cache.load([Agent].self, for: .agents(orgID: orgID)) {
			agents = cachedAgents
			settledAgents = Loaded(orgID: orgID, value: ())
		} else {
			agents = []
			settledAgents = nil
		}
		if let cachedActivity = cache.load(Activity.self, for: .activity(orgID: orgID)) {
			loadedActivity = Loaded(orgID: orgID, value: cachedActivity)
			failedActivity = nil
		}
	}

	func clear(wipeCache: Bool = true) {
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
		archivedAgents = []
		personaColors = [:]
		personaMascots = [:]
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
		for task in inFlightAttachmentDownloads.values {
			task.cancel()
		}
		inFlightAttachmentDownloads = [:]
		attachmentCache = [:]
		attachmentCacheOrder = []
	}

	func handle(_ error: any Error, session: Int) {
		guard session == self.session, !Self.isCancellation(error) else { return }
		// The stored sign-in is gone or was refused: back to the sign-in screen.
		if error as? SignInError == .notSignedIn {
			clear()
			return
		}
		errorMessage = error.localizedDescription
	}

	static func isCancellation(_ error: any Error) -> Bool {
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
