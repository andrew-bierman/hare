import Testing

@testable import HareKit

@MainActor
struct AppModelTests {
	@Test func signInLoadsOrgsAndTheFirstOrgsAgents() async {
		let model = AppModel(client: StubHareClient())
		#expect(!model.isSignedIn)

		await model.signIn()

		#expect(model.isSignedIn)
		#expect(model.orgs.map(\.id) == ["org_personal", "org_team"])
		#expect(model.selectedOrgID == "org_personal")
		#expect(model.agents.map(\.name) == ["Assistant", "Notes"])
	}

	@Test func switchingOrgsScopesAgentsAndClearsAStaleSelection() async {
		let model = AppModel(client: StubHareClient())
		await model.signIn()
		model.selectedAgentID = "agent_assistant"

		model.selectedOrgID = "org_team"
		await model.loadAgents()

		#expect(model.agents.map(\.id) == ["agent_support"])
		#expect(model.selectedAgentID == nil)
	}

	@Test func signOutClearsState() async {
		let model = AppModel(client: StubHareClient())
		await model.signIn()
		model.signOut()

		#expect(!model.isSignedIn)
		#expect(model.orgs.isEmpty && model.agents.isEmpty)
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

	func orgs() async throws -> [Org] {
		await gate()
		return StubHareClient.sampleOrgs
	}

	func agents(orgId: Org.ID) async throws -> [Agent] {
		await gate()
		return StubHareClient.sampleAgents.filter { $0.orgId == orgId }
	}
}

@MainActor
struct StaleLoadTests {
	@Test func aLoadInFlightAtSignOutIsDropped() async {
		let client = GatedClient()
		let model = AppModel(client: client)
		let signIn = Task { await model.signIn() }
		while await client.pending == 0 { await Task.yield() }

		model.signOut()
		await client.release()
		await signIn.value

		#expect(model.orgs.isEmpty && model.agents.isEmpty)
	}

	@Test func agentsForAnOrgNoLongerSelectedAreDropped() async {
		let client = GatedClient()
		let gated = AppModel(client: client)
		let signIn = Task { await gated.signIn() }
		while await client.pending == 0 { await Task.yield() }
		await client.release()
		while await client.pending == 0 { await Task.yield() }  // agents for org_personal in flight

		gated.selectedOrgID = "org_team"
		await client.release()
		await signIn.value

		#expect(gated.agents.isEmpty)
	}
}
