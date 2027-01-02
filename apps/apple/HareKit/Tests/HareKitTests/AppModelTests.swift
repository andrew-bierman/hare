import Foundation
import Testing

@testable import HareKit

/// The stub signs in without a browser.
let neverCalled: WebAuthenticate = { _, _ in throw CancellationError() }

@MainActor
struct AppModelTests {
	@Test func signInLoadsOrgsAndTheFirstOrgsAgents() async {
		let model = AppModel(client: StubHareClient())
		#expect(!model.isSignedIn)

		await model.signIn(using: neverCalled)

		#expect(model.isSignedIn)
		#expect(model.orgs.map(\.id) == ["org_personal", "org_team"])
		#expect(model.selectedOrgID == "org_personal")
		#expect(model.agents.map(\.name) == ["Assistant", "Notes"])
	}

	@Test func appleSignInLoadsOrgsAndTheFirstOrgsAgents() async {
		let model = AppModel(client: StubHareClient())
		await model.signInWithApple(AppleSignInCredential(identityToken: "apple.id.token"))

		#expect(model.isSignedIn)
		#expect(model.orgs.map(\.id) == ["org_personal", "org_team"])
		#expect(model.agents.map(\.name) == ["Assistant", "Notes"])
	}

	@Test func appleSheetCancellationDoesNotShowAnError() {
		let model = AppModel(client: StubHareClient())
		let canceled = NSError(
			domain: "com.apple.AuthenticationServices.AuthorizationError", code: 1001)
		model.signInWithAppleFailed(canceled)

		#expect(model.errorMessage == nil)
	}

	@Test func startingAppleSignInClearsStaleErrorWhenCanceled() async {
		let model = AppModel(client: StubHareClient())
		model.errorMessage = "Previous error"
		await model.signIn(using: neverCalled)

		#expect(model.errorMessage == nil)
	}

	@Test func switchingOrgsScopesAgents() async {
		let model = AppModel(client: StubHareClient())
		await model.signIn(using: neverCalled)

		model.selectedOrgID = "org_team"
		await model.loadAgents()

		#expect(model.agents.map(\.id) == ["agent_support"])
	}

	@Test func switchingOrgsHidesTheOldOrgsDataAtOnce() async {
		let model = AppModel(client: StubHareClient(activity: .sample))
		await model.signIn(using: neverCalled)
		await model.loadActivity()
		#expect(model.activity?.hasRuns == true)
		#expect(!model.isLoadingAgents)

		model.selectedOrgID = "org_team"

		#expect(model.activity == nil)
		#expect(model.agents.isEmpty)
		#expect(model.isLoadingAgents)
		// Back before the team's agents came: still loading, not an org without agents.
		model.selectedOrgID = "org_personal"
		#expect(model.agents.isEmpty && model.isLoadingAgents)

		model.selectedOrgID = "org_team"
		await model.refresh()
		#expect(model.activity?.hasRuns == false)
		#expect(model.agents.map(\.id) == ["agent_support"])
		#expect(!model.isLoadingAgents)
	}

	@Test func aServerWithoutActivityKeepsTheRestWorking() async {
		let model = AppModel(client: StubHareClient(activity: .unsupported))
		await model.signIn(using: neverCalled)
		await model.refresh()

		#expect(model.activity == nil)
		#expect(model.activityFailure == .unsupported)
		// Home shows it in place; the app-wide alert must not.
		#expect(model.errorMessage == nil)
		#expect(model.agents.map(\.name) == ["Assistant", "Notes"])

		model.selectedOrgID = "org_team"
		#expect(model.activityFailure == nil)
	}

	@Test func signOutClearsActivity() async {
		let model = AppModel(client: StubHareClient(activity: .sample))
		await model.signIn(using: neverCalled)
		await model.loadActivity()
		await model.signOut()
		#expect(model.activity == nil)
	}

	@Test func restoreResumesAStoredSignIn() async {
		let model = AppModel(client: StubHareClient(signedIn: true))
		await model.restore()
		#expect(model.isSignedIn)
		#expect(model.agents.map(\.name) == ["Assistant", "Notes"])
	}

	@Test func restoreWithoutAStoredSignInStaysSignedOut() async {
		let model = AppModel(client: StubHareClient())
		await model.restore()
		#expect(!model.isSignedIn)
	}

	@Test func signOutClearsState() async {
		let model = AppModel(client: StubHareClient())
		await model.signIn(using: neverCalled)
		await model.signOut()

		#expect(!model.isSignedIn)
		#expect(model.orgs.isEmpty && model.agents.isEmpty)
	}

	@Test func deleteAccountSaysWhenAppleStillListsHare() async throws {
		let model = AppModel(client: StubHareClient(appleAccessRemains: true))
		await model.signIn(using: neverCalled)

		try await model.deleteAccount()

		#expect(!model.isSignedIn)
		#expect(model.errorMessage?.contains("Sign in with Apple") == true)
	}

	@Test func deleteAccountClearsStateOnSuccess() async throws {
		let model = AppModel(client: StubHareClient())
		await model.signIn(using: neverCalled)

		try await model.deleteAccount()

		#expect(!model.isSignedIn)
		#expect(model.orgs.isEmpty && model.agents.isEmpty && model.user == nil)
		#expect(model.errorMessage == nil)
	}

	@Test func deleteAccountFailureKeepsTheSessionAndThrowsWhy() async {
		let model = AppModel(client: StubHareClient(deleteAccountFails: true))
		await model.signIn(using: neverCalled)

		var reason: String?
		do { try await model.deleteAccount() } catch { reason = error.localizedDescription }

		#expect(reason == "Could not delete your account.")
		#expect(model.isSignedIn)
		// The Account screen shows it in place; the app-wide alert must not repeat it.
		#expect(model.errorMessage == nil)
	}

	@Test(arguments: [false, true])
	func aDeletionWithNoAnswerIsNotReportedAsUndone(signedOutByAnotherCall: Bool) async throws {
		let store = InMemoryTokenStore(TokenSet(accessToken: "at", refreshToken: "rt", expiresAt: .distantFuture))
		let client = APIClient(
			baseURL: URL(string: "https://hare.test")!, store: store, transport: LostReplyTransport())
		let model = AppModel(client: client)
		model.isSignedIn = true

		await #expect(throws: DeletionUnanswered.self) { try await model.deleteAccount() }
		#expect(model.isSignedIn)
		if signedOutByAnotherCall {
			model.handleSessionInvalidated()
		} else {
			await #expect(throws: SignInError.notSignedIn) { try await model.deleteAccount() }
		}

		#expect(!model.isSignedIn)
		#expect(model.errorMessage == Self.unconfirmed)
	}

	private static let unconfirmed =
		"We couldn't confirm that your account was deleted. Sign in to check. If it's gone, signing in creates a new account."

	/// Offline, and a sign-in that cannot be renewed just now: neither sends a deletion request.
	@Test(arguments: [false, true])
	func aDeletionThatWasNeverSentIsNotReportedAsUnconfirmed(renewalFails: Bool) async throws {
		let store = InMemoryTokenStore(
			TokenSet(accessToken: "at", refreshToken: "rt", expiresAt: renewalFails ? .distantPast : .distantFuture))
		let transport = FirstFailureTransport(renewalFails ? nil : URLError(.notConnectedToInternet))
		let model = AppModel(client: APIClient(baseURL: URL(string: "https://hare.test")!, store: store, transport: transport))
		model.isSignedIn = true

		await #expect(throws: (any Error).self) { try await model.deleteAccount() }
		model.handleSessionInvalidated()

		#expect(model.errorMessage != Self.unconfirmed)
	}

	@Test func anAccountThatStillAnswersWithdrawsTheNotice() async throws {
		let model = AppModel(client: StubHareClient(signedIn: true, deletion: .lost))
		model.isSignedIn = true

		await #expect(throws: (any Error).self) { try await model.deleteAccount() }
		await model.loadUser()
		model.handleSessionInvalidated()

		#expect(model.errorMessage != Self.unconfirmed)
	}

	@Test func aReplyLostAfterTheSignInEndedIsStillReported() async throws {
		let store = InMemoryTokenStore(TokenSet(accessToken: "at", refreshToken: "rt", expiresAt: .distantFuture))
		let transport = FirstFailureTransport(URLError(.networkConnectionLost))
		let model = AppModel(client: APIClient(baseURL: URL(string: "https://hare.test")!, store: store, transport: transport))
		model.isSignedIn = true
		await transport.beforeFailing { await model.handleSessionInvalidated() }

		await #expect(throws: (any Error).self) { try await model.deleteAccount() }

		#expect(model.errorMessage == Self.unconfirmed)
	}

	@Test func onlyAConflictSaysTheAccountIsClosing() {
		let closing = APIError.server(status: 409, error: "CONFLICT", message: "This account is being deleted.")
		#expect(AppModel.closingAccountMessage(closing) == "This account is being deleted.")
		let refused = APIError.server(status: 500, error: "INTERNAL", message: "Could not delete your account.")
		#expect(AppModel.closingAccountMessage(refused) == nil)
		#expect(AppModel.closingAccountMessage(URLError(.timedOut)) == nil)
	}

	@Test func enterAndExitDemoModeTransitionsCleanlyWithoutTouchingLiveClient() async throws {
		let liveClient = DemoRecordingClient()
		let model = AppModel(client: liveClient)
		#expect(!model.isDemoMode)
		#expect(!model.isSignedIn)

		await model.enterDemoMode()

		#expect(model.isDemoMode)
		#expect(model.isSignedIn)
		#expect(model.orgs.map(\.id) == ["org_personal", "org_team"])
		#expect(model.selectedOrgID == "org_personal")
		#expect(model.agents.map(\.name) == ["Assistant", "Notes"])
		#expect(model.user?.name == "Ada Lovelace")
		#expect(model.activity?.hasRuns == true)

		let agent = try #require(model.agents.first)
		let chat = try #require(model.chatSession(for: agent))
		let runTask = Task { await chat.run() }
		defer { runTask.cancel() }
		for _ in 0..<50 where chat.status != .connected || chat.messages.isEmpty {
			try await Task.sleep(for: .milliseconds(10))
		}
		#expect(chat.status == .connected)
		#expect(chat.messages.count == StubHareClient.sampleThread.count)

		chat.draft = "Hello demo"
		await chat.send()
		for _ in 0..<50 where chat.isBusy || chat.messages.count <= StubHareClient.sampleThread.count + 1 {
			try await Task.sleep(for: .milliseconds(10))
		}
		#expect(chat.messages.last?.text.contains("Hello from the **stub** agent.") == true)
		runTask.cancel()

		model.exitDemoMode()

		#expect(!model.isDemoMode)
		#expect(!model.isSignedIn)
		#expect(model.orgs.isEmpty && model.agents.isEmpty && model.user == nil && model.activity == nil)
		#expect(model.selectedOrgID == nil)
		#expect(await liveClient.signOutCount == 0)

		// Live client is restored: restore() queries liveClient rather than the stub.
		await model.restore()
		#expect(await liveClient.hasSessionCount == 1)
		#expect(!model.isSignedIn)
	}

	@Test func signOutInDemoModeExitsDemoWithoutCallingLiveSignOut() async {
		let liveClient = DemoRecordingClient()
		let model = AppModel(client: liveClient)

		await model.enterDemoMode()
		#expect(model.isDemoMode)

		await model.signOut()

		#expect(!model.isDemoMode)
		#expect(!model.isSignedIn)
		#expect(await liveClient.signOutCount == 0)
	}
}

private actor DemoRecordingClient: HareClient {
	private(set) var signOutCount = 0
	private(set) var hasSessionCount = 0

	func hasSession() async -> Bool {
		hasSessionCount += 1
		return false
	}
	func signIn(using authenticate: WebAuthenticate) async throws {}
	func signInWithApple(_ credential: AppleSignInCredential) async throws {}
	func signOut() async { signOutCount += 1 }
	func orgs() async throws -> [Org] { [] }
	func agents(orgId: Org.ID) async throws -> [Agent] { [] }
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

/// Returns orgs and agents only after `release()`, so a test can act while a load is in flight.
private actor GatedClient: HareClient {
	private var waiters: [CheckedContinuation<Void, Never>] = []

	func release() {
		for waiter in waiters { waiter.resume() }
		waiters = []
	}

	/// Lets only the newest call return.
	func releaseNewest() {
		waiters.popLast()?.resume()
	}

	var pending: Int { waiters.count }
	private var activityCalls = 0

	private func gate() async {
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

	func agents(orgId: Org.ID) async throws -> [Agent] {
		await gate()
		return StubHareClient.sampleAgents[orgId] ?? []
	}

	/// `days` counts the calls, so a test can tell the responses apart.
	func activity(orgId: Org.ID, days: Int) async throws -> Activity {
		activityCalls += 1
		let call = activityCalls
		await gate()
		return Activity(timeZone: orgId, days: call)
	}

	func connectToken(orgId: Org.ID, agentId: Agent.ID) async throws -> ConnectToken {
		throw CancellationError()
	}

	func openChat(orgId: Org.ID, agentId: Agent.ID) async throws -> any ChatSocket {
		throw CancellationError()
	}

	func openVoice(orgId: Org.ID, agentId: Agent.ID) async throws -> any VoiceSocket {
		throw CancellationError()
	}

	func catalog(_ kind: CatalogKind) async throws -> [CatalogModel] { [] }
	func definitionSchema() async throws -> JSONValue { [:] }

	func agentDefinition(orgId: Org.ID, agentId: Agent.ID) async throws -> AgentDefinitionResponse {
		throw CancellationError()
	}

	func saveVersion(orgId: Org.ID, agentId: Agent.ID, definition: JSONValue) async throws -> SaveVersionResponse {
		throw CancellationError()
	}
}

@MainActor
struct StaleLoadTests {
	@Test func aLoadInFlightAtSignOutIsDropped() async {
		let client = GatedClient()
		let model = AppModel(client: client)
		let signIn = Task { await model.signIn(using: neverCalled) }
		while await client.pending == 0 { await Task.yield() }

		await model.signOut()
		await client.release()
		await signIn.value

		#expect(model.orgs.isEmpty && model.agents.isEmpty)
	}

	@Test func agentsForAnOrgNoLongerSelectedAreDropped() async {
		let client = GatedClient()
		let gated = AppModel(client: client)
		let signIn = Task { await gated.signIn(using: neverCalled) }
		while await client.pending == 0 { await Task.yield() }
		await client.release()
		while await client.pending == 0 { await Task.yield() }  // agents for org_personal in flight

		gated.selectedOrgID = "org_team"
		await client.release()
		await signIn.value

		#expect(gated.agents.isEmpty)
	}

	/// Signed in on `org_personal`, with nothing in flight.
	private func signedIn(_ client: GatedClient) async -> AppModel {
		let model = AppModel(client: client)
		let signIn = Task { await model.signIn(using: neverCalled) }
		for _ in 0..<2 {  // orgs, then agents
			while await client.pending == 0 { await Task.yield() }
			await client.release()
		}
		await signIn.value
		return model
	}

	@Test func activityForAnOrgNoLongerSelectedIsDropped() async {
		let client = GatedClient()
		let model = await signedIn(client)
		let load = Task { await model.loadActivity() }
		while await client.pending == 0 { await Task.yield() }

		model.selectedOrgID = "org_team"
		await client.release()
		await load.value

		#expect(model.activity == nil)
		model.selectedOrgID = "org_personal"
		#expect(model.activity == nil)
	}

	@Test func aSlowOlderActivityResponseDoesNotReplaceANewerOne() async {
		let client = GatedClient()
		let model = await signedIn(client)
		let older = Task { await model.loadActivity() }
		while await client.pending < 1 { await Task.yield() }
		let newer = Task { await model.loadActivity() }
		while await client.pending < 2 { await Task.yield() }

		await client.releaseNewest()
		await newer.value
		#expect(model.activity?.days == 2)
		await client.release()
		await older.value

		#expect(model.activity?.days == 2)
	}

	@Test func activityInFlightAtSignOutIsDropped() async {
		let client = GatedClient()
		let model = await signedIn(client)
		let load = Task { await model.loadActivity() }
		while await client.pending == 0 { await Task.yield() }
		await model.signOut()
		await client.release()
		await load.value
		#expect(model.activity == nil)
	}

	@Test func sessionInvalidationTransitionsCleanlyToSignedOut() async throws {
		let store = InMemoryTokenStore(TokenSet(accessToken: "at", refreshToken: "rt", expiresAt: .distantFuture))
		let rejectRefresh = Flag()
		let transport = AppModelFakeTransport { request in
			if request.url?.path == "/api/auth/oauth2/token" {
				return (400, #"{"error":"invalid_grant"}"#)
			}
			if await rejectRefresh.value {
				return (401, #"{"error":"UNAUTHORIZED","message":"expired"}"#)
			}
			if request.url?.path == "/api/v1/me" {
				return (200, #"{"user":{"id":"u1","name":"Test","email":"t@example.com"},"orgs":[{"id":"o1","name":"Org","slug":"org","role":"owner"}]}"#)
			}
			return (200, #"{"agents":[]}"#)
		}
		let client = APIClient(baseURL: URL(string: "https://hare.test")!, store: store, transport: transport)
		let model = AppModel(client: client)
		await model.restore()
		#expect(model.isSignedIn)

		await rejectRefresh.set()
		// Even a direct client call (e.g. from a sheet) must route back to sign-in instead of leaving limbo.
		await #expect(throws: SignInError.notSignedIn) { _ = try await model.client.orgs() }
		for _ in 0..<10 where model.isSignedIn { await Task.yield() }
		#expect(!model.isSignedIn)
		#expect(model.orgs.isEmpty)
	}

	@Test func notSignedInFromAuthenticatedActionTransitionsToSignedOut() async {
		let model = AppModel(client: NotSignedInActionClient())
		await model.signIn(using: neverCalled)
		#expect(model.isSignedIn)

		await #expect(throws: SignInError.notSignedIn) { _ = try await model.createInviteLink() }
		#expect(!model.isSignedIn)
		#expect(model.orgs.isEmpty)
	}

	@Test func inviteURLAndSelectionHelpersResolveExpectedValues() async {
		let defaultModel = AppModel(client: StubHareClient())
		#expect(defaultModel.inviteURL(for: "inv_123").absoluteString == "https://hare.biermancollective.com/invite/inv_123")

		let customModel = AppModel(
			client: StubHareClient(),
			webURL: URL(string: "https://staging.hare.test")!
		)
		#expect(customModel.inviteURL(for: "inv_abc").absoluteString == "https://staging.hare.test/invite/inv_abc")

		await customModel.signIn(using: neverCalled)
		#expect(customModel.selectedOrg?.id == "org_personal")
	}

	@Test func refreshPopulatesUserActivityAndUsageInParallel() async {
		let model = AppModel(client: StubHareClient(activity: .sample))
		await model.signIn(using: neverCalled)
		await model.refresh()

		#expect(model.user?.id == "user_stub")
		#expect(model.orgs.count == 2)
		#expect(model.agents.count == 2)
		#expect(model.activity?.hasRuns == true)
		#expect(model.usageSummary != nil)
	}

	@Test func downloadAttachmentCoalescesConcurrentDownloadsForSameURL() async throws {
		let client = CoalescingDownloadClient()
		let model = AppModel(client: client)
		let url = "https://hare.test/files/report.png"

		let first = Task { try await model.downloadAttachment(urlString: url) }
		let second = Task { try await model.downloadAttachment(urlString: url) }
		while await client.pendingCount < 1 { await Task.yield() }
		await client.releaseAll()

		let (a, b) = try await (first.value, second.value)
		#expect(a.data == Data("payload".utf8))
		#expect(b.data == Data("payload".utf8))
		#expect(a.contentType == "image/png")
		#expect(await client.downloadCalls == 1)

		// Subsequent request hits the in-memory LRU cache without another network call.
		let cached = try await model.downloadAttachment(urlString: url)
		#expect(cached.data == Data("payload".utf8))
		#expect(await client.downloadCalls == 1)
	}
}

private actor AppModelFakeTransport: HTTPTransport {
	private let handler: @Sendable (URLRequest) async throws -> (Int, String)
	init(_ handler: @escaping @Sendable (URLRequest) async throws -> (Int, String)) { self.handler = handler }
	func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
		let (status, body) = try await handler(request)
		let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
		return (Data(body.utf8), response)
	}
}

private actor Flag {
	private(set) var value = false
	func set() { value = true }
}

private struct NotSignedInActionClient: HareClient {
	func hasSession() async -> Bool { true }
	func signIn(using authenticate: WebAuthenticate) async throws {}
	func signInWithApple(_ credential: AppleSignInCredential) async throws {}
	func signOut() async {}
	func orgs() async throws -> [Org] {
		[Org(id: "org_1", name: "Personal", slug: "personal", role: .owner)]
	}
	func agents(orgId: Org.ID) async throws -> [Agent] { [] }
	func connectToken(orgId: Org.ID, agentId: Agent.ID) async throws -> ConnectToken {
		throw CancellationError()
	}
	func openChat(orgId: Org.ID, agentId: Agent.ID) async throws -> any ChatSocket {
		throw CancellationError()
	}
	func openVoice(orgId: Org.ID, agentId: Agent.ID) async throws -> any VoiceSocket {
		throw CancellationError()
	}
	func catalog(_ kind: CatalogKind) async throws -> [CatalogModel] { [] }
	func definitionSchema() async throws -> JSONValue { [:] }
	func agentDefinition(orgId: Org.ID, agentId: Agent.ID) async throws -> AgentDefinitionResponse {
		throw CancellationError()
	}
	func saveVersion(orgId: Org.ID, agentId: Agent.ID, definition: JSONValue) async throws -> SaveVersionResponse {
		throw CancellationError()
	}
	func createInviteLink(orgId: Org.ID) async throws -> CreatedInviteResponse {
		throw SignInError.notSignedIn
	}
}

private actor CoalescingDownloadClient: HareClient {
	private(set) var downloadCalls = 0
	private var waiters: [CheckedContinuation<Void, Never>] = []
	var pendingCount: Int { waiters.count }

	func releaseAll() {
		let current = waiters
		waiters.removeAll()
		for waiter in current { waiter.resume() }
	}

	func hasSession() async -> Bool { true }
	func signIn(using authenticate: WebAuthenticate) async throws {}
	func signInWithApple(_ credential: AppleSignInCredential) async throws {}
	func signOut() async {}
	func orgs() async throws -> [Org] { [] }
	func agents(orgId: Org.ID) async throws -> [Agent] { [] }
	func connectToken(orgId: Org.ID, agentId: Agent.ID) async throws -> ConnectToken {
		throw CancellationError()
	}
	func openChat(orgId: Org.ID, agentId: Agent.ID) async throws -> any ChatSocket {
		throw CancellationError()
	}
	func openVoice(orgId: Org.ID, agentId: Agent.ID) async throws -> any VoiceSocket {
		throw CancellationError()
	}
	func catalog(_ kind: CatalogKind) async throws -> [CatalogModel] { [] }
	func definitionSchema() async throws -> JSONValue { [:] }
	func agentDefinition(orgId: Org.ID, agentId: Agent.ID) async throws -> AgentDefinitionResponse {
		throw CancellationError()
	}
	func saveVersion(orgId: Org.ID, agentId: Agent.ID, definition: JSONValue) async throws -> SaveVersionResponse {
		throw CancellationError()
	}
	func downloadFile(url: URL) async throws -> (data: Data, contentType: String?) {
		downloadCalls += 1
		await withCheckedContinuation { waiters.append($0) }
		return (Data("payload".utf8), "image/png")
	}
}

/// The server deletes the account but the reply is lost, and from then on the tokens are refused.
private actor LostReplyTransport: HTTPTransport {
	private var deleted = false

	func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
		if !deleted {
			deleted = true
			throw URLError(.networkConnectionLost)
		}
		let isAPI = request.url?.path.hasPrefix("/api/v1/") == true
		let body = isAPI ? #"{"error":"UNAUTHORIZED","message":"The access token is invalid or expired."}"# : #"{"error":"invalid_grant"}"#
		let response = HTTPURLResponse(url: request.url!, statusCode: isAPI ? 401 : 400, httpVersion: nil, headerFields: nil)!
		return (Data(body.utf8), response)
	}
}

/// The first request fails with `error`, or with a 503 when there is none.
private actor FirstFailureTransport: HTTPTransport {
	private var error: URLError?
	private var hook: (@Sendable () async -> Void)?
	private var failed = false

	init(_ error: URLError?) {
		self.error = error
	}

	func beforeFailing(_ hook: @escaping @Sendable () async -> Void) {
		self.hook = hook
	}

	func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
		if !failed {
			failed = true
			await hook?()
			if let error { throw error }
		}
		let response = HTTPURLResponse(url: request.url!, statusCode: 503, httpVersion: nil, headerFields: nil)!
		return (Data(), response)
	}
}
