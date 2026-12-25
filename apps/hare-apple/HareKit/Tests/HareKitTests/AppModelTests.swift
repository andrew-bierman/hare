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

	@Test func switchingOrgsScopesAgentsAndClearsAStaleSelection() async {
		let model = AppModel(client: StubHareClient())
		await model.signIn(using: neverCalled)
		model.selectedAgentID = "agent_assistant"

		model.selectedOrgID = "org_team"
		await model.loadAgents()

		#expect(model.agents.map(\.id) == ["agent_support"])
		#expect(model.selectedAgentID == nil)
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
}

/// Returns orgs and agents only after `release()`, so a test can act while a load is in flight.
private actor GatedClient: HareClient {
	private var waiters: [CheckedContinuation<Void, Never>] = []

	func release() {
		for waiter in waiters { waiter.resume() }
		waiters = []
	}

	var pending: Int { waiters.count }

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
}
