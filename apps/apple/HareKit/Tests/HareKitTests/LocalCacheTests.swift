import Foundation
import Testing

@testable import HareKit

@MainActor
struct LocalCacheTests {
	private func tempCacheDir() -> URL {
		FileManager.default.temporaryDirectory
			.appending(path: "hare-cache-tests-\(UUID().uuidString)", directoryHint: .isDirectory)
	}

	// MARK: - SharingLocalCache

	@Test func diskCachePersistsAcrossInstancesAndHandlesMisses() throws {
		let dir = tempCacheDir()
		defer { try? FileManager.default.removeItem(at: dir) }

		let writer = SharingLocalCache(directory: dir)
		#expect(writer.load([Org].self, for: .orgs) == nil)

		let orgs = StubHareClient.sampleOrgs
		let user = Me.User(id: "u1", name: "Ada", email: "ada@example.com", image: nil)
		writer.save(orgs, for: .orgs)
		writer.save(user, for: .user)

		// Fresh instance reads from disk (cold launch).
		let reader = SharingLocalCache(directory: dir)
		#expect(reader.load([Org].self, for: .orgs) == orgs)
		#expect(reader.load(Me.User.self, for: .user) == user)
		#expect(reader.load([Agent].self, for: .agents(orgID: "org_personal")) == nil)
	}

	@Test func diskCacheScopesByBaseURL() {
		let urlA = URL(string: "https://cache-test-a-\(UUID().uuidString).example.com")!
		let urlB = URL(string: "https://cache-test-b-\(UUID().uuidString).example.com")!
		let cacheA = SharingLocalCache(baseURL: urlA)
		let cacheB = SharingLocalCache(baseURL: urlB)
		defer {
			cacheA.clearAll()
			cacheB.clearAll()
		}

		cacheA.save(StubHareClient.sampleOrgs, for: .orgs)

		#expect(cacheA.load([Org].self, for: .orgs) == StubHareClient.sampleOrgs)
		#expect(cacheB.load([Org].self, for: .orgs) == nil)
	}

	@Test func sha256HexProducesDeterministicLowercase64CharDigest() {
		// Known SHA-256("") = e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
		#expect(sha256Hex("") == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
		#expect(CacheKey.agents(orgID: "org_123").fileName == "agents-\(sha256Hex("org_123")).json")
	}

	@Test func corruptAndIncompatibleSchemaFilesAreDeletedAndReturnNil() throws {
		let dir = tempCacheDir()
		defer { try? FileManager.default.removeItem(at: dir) }
		try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)

		let corruptURL = dir.appending(path: CacheKey.orgs.fileName)
		try Data("not valid json {{{".utf8).write(to: corruptURL)

		let wrongVersionURL = dir.appending(path: CacheKey.user.fileName)
		let futureEnvelope = CacheEnvelope(
			schemaVersion: SharingLocalCache.schemaVersion + 1,
			savedAt: Date(),
			value: Me.User(id: "u1", name: "Ada", email: "ada@example.com", image: nil)
		)
		let encoder = JSONEncoder()
		encoder.dateEncodingStrategy = .iso8601
		try encoder.encode(futureEnvelope).write(to: wrongVersionURL)

		let cache = SharingLocalCache(directory: dir)
		#expect(cache.load([Org].self, for: .orgs) == nil)
		#expect(cache.load(Me.User.self, for: .user) == nil)

		// FileStorageKey may keep a 0-byte sentinel file for DispatchSource observation;
		// the corrupt/incompatible payload itself must be cleared.
		let corruptData = try? Data(contentsOf: corruptURL)
		let wrongVersionData = try? Data(contentsOf: wrongVersionURL)
		#expect(corruptData == nil || corruptData?.isEmpty == true)
		#expect(wrongVersionData == nil || wrongVersionData?.isEmpty == true)
	}

	// MARK: - AppModel Stale-While-Revalidate

	@Test func restoreHydratesImmediatelyFromCacheThenRevalidatesInBackground() async throws {
		let dir = tempCacheDir()
		defer { try? FileManager.default.removeItem(at: dir) }

		// First launch: populate cache.
		do {
			let cache = SharingLocalCache(directory: dir)
			let first = AppModel(client: StubHareClient(signedIn: true, activity: .sample), cache: cache)
			await first.restore()
			await first.loadActivity()
		}

		// Second launch: gated client holds network responses so we can observe immediate hydration.
		let cache = SharingLocalCache(directory: dir)
		let client = RevalidatingClient()
		let model = AppModel(client: client, cache: cache)

		let restoreTask = Task { await model.restore() }
		await eventually { await client.pending > 0 }

		// Hydrated synchronously before any network call returned.
		#expect(model.isSignedIn)
		#expect(model.user?.name == "Ada Lovelace")
		#expect(model.orgs.map(\.id) == ["org_personal", "org_team"])
		#expect(model.selectedOrgID == "org_personal")
		#expect(model.agents.map(\.name) == ["Assistant", "Notes"])
		#expect(!model.isLoadingAgents)
		#expect(model.activity?.hasRuns == true)

		// Now let background network refresh complete with updated data (including loadAgents after loadOrgs).
		await client.openGate()
		await restoreTask.value

		#expect(model.user?.name == "Grace Hopper")
		#expect(model.agents.map(\.name) == ["Fresh Assistant"])
		#expect(model.activity?.timeZone == "America/New_York")

		// Updated data is persisted for the next cold launch.
		let thirdCache = SharingLocalCache(directory: dir)
		#expect(thirdCache.load(Me.User.self, for: .user)?.name == "Grace Hopper")
		#expect(thirdCache.load([Agent].self, for: .agents(orgID: "org_personal"))?.map(\.name) == ["Fresh Assistant"])
	}

	@Test func switchingOrgsShowsCachedAgentsAndActivityWithNoBlankFlash() async {
		let cache = SharingLocalCache.inMemory()
		let model = AppModel(client: StubHareClient(activity: .sample), cache: cache)
		await model.signIn(using: neverCalled)
		await model.loadActivity()

		// Visit org_team so its agents and activity are cached too.
		model.selectedOrgID = "org_team"
		await model.refresh()
		#expect(model.agents.map(\.id) == ["agent_support"])

		// Switch back to org_personal: immediate hydration, no blank flash or loading state.
		model.selectedOrgID = "org_personal"
		#expect(model.agents.map(\.name) == ["Assistant", "Notes"])
		#expect(!model.isLoadingAgents)
		#expect(model.activity?.hasRuns == true)

		// Switch to an uncached org: clears old org data and shows loading state.
		model.selectedOrgID = "org_uncached"
		#expect(model.agents.isEmpty)
		#expect(model.isLoadingAgents)
		#expect(model.activity == nil)
	}

	@Test func signOutWipesDiskAndMemoryCache() async {
		let dir = tempCacheDir()
		defer { try? FileManager.default.removeItem(at: dir) }

		let cache = SharingLocalCache(directory: dir)
		let model = AppModel(client: StubHareClient(signedIn: true, activity: .sample), cache: cache)
		await model.restore()
		await model.loadActivity()

		#expect(cache.load([Org].self, for: .orgs) != nil)

		await model.signOut()

		#expect(cache.load([Org].self, for: .orgs) == nil)
		#expect(cache.load(Me.User.self, for: .user) == nil)
		#expect(cache.load([Agent].self, for: .agents(orgID: "org_personal")) == nil)
		#expect(cache.load(Activity.self, for: .activity(orgID: "org_personal")) == nil)

		let fresh = SharingLocalCache(directory: dir)
		#expect(fresh.load([Org].self, for: .orgs) == nil)
		#expect(fresh.load(Me.User.self, for: .user) == nil)
		#expect(fresh.load([Agent].self, for: .agents(orgID: "org_personal")) == nil)
		#expect(fresh.load(Activity.self, for: .activity(orgID: "org_personal")) == nil)
	}

	@Test func userChangeWithoutSignOutWipesPreviousUsersCache() async {
		let cache = SharingLocalCache.inMemory()
		let staleUser = Me.User(id: "user_old", name: "Old User", email: "old@example.com", image: nil)
		cache.save(staleUser, for: .user)
		cache.save(Activity.sample(), for: .activity(orgID: "org_other"))

		let model = AppModel(client: StubHareClient(signedIn: true), cache: cache)
		await model.restore()

		#expect(model.user?.id == "user_stub")
		#expect(cache.load(Me.User.self, for: .user)?.id == "user_stub")
		#expect(cache.load(Activity.self, for: .activity(orgID: "org_other")) == nil)
	}

	@Test func demoModeDoesNotOverwriteOrWipeLiveCache() async {
		let cache = SharingLocalCache.inMemory()
		let realUser = Me.User(id: "user_real", name: "Real User", email: "real@example.com", image: nil)
		cache.save(realUser, for: .user)

		let model = AppModel(client: StubHareClient(), cache: cache)
		await model.enterDemoMode()
		#expect(model.user?.id == "user_stub")
		model.exitDemoMode()

		#expect(cache.load(Me.User.self, for: .user) == realUser)
	}

	// MARK: - ChatSession Cache

	@Test func chatSessionHydratesFromCacheImmediatelyThenUpdatesOnConnect() async throws {
		let cache = SharingLocalCache.inMemory()
		let cachedMessages = [
			UIMessage.user("Cached question", id: "m1"),
			UIMessage(id: "m2", role: .assistant, parts: [["type": "text", "text": "Cached answer"]]),
		]
		let cachedTime = Date(timeIntervalSince1970: 1_700_000_000)
		let snapshot = CachedChatSession(
			messages: cachedMessages,
			times: ["m1": cachedTime],
			voiceEnabled: true,
			modelLabel: "Cached Model",
			contextWindow: 128_000,
			compactAfterTokens: 96_000,
			mcpServers: [
				McpServerStatus(
					name: "linear", url: "https://mcp.example.com/linear",
					state: .authenticating, authUrl: "http://insecure.example.com/auth")
			]
		)
		cache.save(snapshot, for: .chatSession(orgID: "org_1", agentID: "agent_1"))

		let socket = CacheFakeSocket()
		let session = ChatSession(
			agentID: "agent_1", orgID: "org_1", cache: cache,
			connector: { socket }, defaults: TestDefaults.make(),
			retryDelay: { _ in .milliseconds(1) }
		)

		// Hydrated synchronously before `run()` connects.
		#expect(session.shown.map(\.id) == ["m1", "m2"])
		#expect(session.times["m1"] == cachedTime)
		#expect(session.voiceEnabled)
		#expect(session.modelLabel == "Cached Model")
		#expect(session.contextWindow == 128_000)
		#expect(session.compactAfterTokens == 96_000)
		#expect(session.mcpServers.first?.signInURL == nil)
		#expect(!session.hasThread)

		// Connect and push fresh thread + settings.
		let runTask = Task { await session.run() }
		defer { runTask.cancel() }

		await socket.push(["type": "cf_agent_identity"])
		await socket.push([
			"type": "cf_agent_chat_messages",
			"messages": [
				["id": "m1", "role": "user", "parts": [["type": "text", "text": "Cached question"]]],
				["id": "m2", "role": "assistant", "parts": [["type": "text", "text": "Cached answer"]]],
				["id": "m3", "role": "user", "parts": [["type": "text", "text": "Fresh follow-up"]]],
			],
		])

		await eventually { session.hasThread && session.shown.count == 3 }
		#expect(session.shown.map(\.id) == ["m1", "m2", "m3"])

		let updated = try #require(cache.load(CachedChatSession.self, for: .chatSession(orgID: "org_1", agentID: "agent_1")))
		#expect(updated.messages.map(\.id) == ["m1", "m2", "m3"])
	}

	@Test func clearAllRemovesPersistedEntries() throws {
		let dir = tempCacheDir()
		defer { try? FileManager.default.removeItem(at: dir) }

		let cache = SharingLocalCache(directory: dir)
		cache.save(StubHareClient.sampleOrgs, for: .orgs)
		#expect(cache.load([Org].self, for: .orgs) == StubHareClient.sampleOrgs)

		cache.clearAll()
		#expect(cache.load([Org].self, for: .orgs) == nil)
	}
}

private actor RevalidatingClient: HareClient {
	private var waiters: [CheckedContinuation<Void, Never>] = []
	private var isOpen = false
	var pending: Int { waiters.count }

	func openGate() {
		isOpen = true
		for waiter in waiters { waiter.resume() }
		waiters.removeAll()
	}

	private func gate() async {
		guard !isOpen else { return }
		await withCheckedContinuation { waiters.append($0) }
	}

	func hasSession() async -> Bool { true }
	func signIn(using authenticate: WebAuthenticate) async throws {}
	func signInWithApple(_ credential: AppleSignInCredential) async throws {}
	func signOut() async {}

	func orgs() async throws -> [Org] {
		await gate()
		return StubHareClient.sampleOrgs
	}

	func currentUser() async throws -> Me.User? {
		await gate()
		return Me.User(id: "user_stub", name: "Grace Hopper", email: "grace@example.com", image: nil)
	}

	func agents(orgId: Org.ID) async throws -> [Agent] {
		await gate()
		return [Agent(id: "agent_fresh", name: "Fresh Assistant", templateId: "assistant", modelId: nil)]
	}

	func activity(orgId: Org.ID, days: Int) async throws -> Activity {
		await gate()
		return Activity(timeZone: "America/New_York", days: days)
	}

	func connectToken(orgId: Org.ID, agentId: Agent.ID) async throws -> ConnectToken { throw CancellationError() }
	func openChat(orgId: Org.ID, agentId: Agent.ID) async throws -> any ChatSocket { throw CancellationError() }
	func openVoice(orgId: Org.ID, agentId: Agent.ID) async throws -> any VoiceSocket { throw CancellationError() }
	func catalog(_ kind: CatalogKind) async throws -> [CatalogModel] { [] }
	func definitionSchema() async throws -> JSONValue { [:] }
	func agentDefinition(orgId: Org.ID, agentId: Agent.ID) async throws -> AgentDefinitionResponse {
		throw CancellationError()
	}
	func saveVersion(orgId: Org.ID, agentId: Agent.ID, definition: JSONValue) async throws -> SaveVersionResponse {
		throw CancellationError()
	}
}

private actor CacheFakeSocket: ChatSocket {
	private var inbox: [String] = []
	private var waiter: CheckedContinuation<String, any Error>?
	private var closed = false

	func isAlive(timeout: Duration) async -> Bool { true }
	func send(_ text: String) async throws {}

	func receive() async throws -> String {
		if !inbox.isEmpty { return inbox.removeFirst() }
		if closed { throw URLError(.networkConnectionLost) }
		return try await withCheckedThrowingContinuation { waiter = $0 }
	}

	nonisolated func close() {
		Task { await drop() }
	}

	private func drop() {
		closed = true
		waiter?.resume(throwing: URLError(.networkConnectionLost))
		waiter = nil
	}

	func push(_ frame: JSONValue) {
		if let waiter {
			self.waiter = nil
			waiter.resume(returning: frame.jsonString)
		} else {
			inbox.append(frame.jsonString)
		}
	}
}
