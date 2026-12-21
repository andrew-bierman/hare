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
