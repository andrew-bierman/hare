import Foundation
import Observation

/// App state behind the split view: sign-in, orgs, the selected org's agents, and the selected agent.
@MainActor
@Observable
public final class AppModel {
	public private(set) var isSignedIn = false
	public private(set) var orgs: [Org] = []
	public private(set) var agents: [Agent] = []
	public var selectedOrgID: Org.ID?
	public var selectedAgentID: Agent.ID?
	public private(set) var errorMessage: String?

	private let client: any HareClient
	/// Bumped on sign-out, so a load that started before it drops its result.
	private var session = 0

	public init(client: any HareClient) {
		self.client = client
	}

	public var selectedAgent: Agent? {
		agents.first { $0.id == selectedAgentID }
	}

	/// Placeholder until S0 lands GitHub sign-in through `ASWebAuthenticationSession`.
	public func signIn() async {
		isSignedIn = true
		await loadOrgs()
	}

	public func signOut() {
		session += 1
		isSignedIn = false
		orgs = []
		agents = []
		selectedOrgID = nil
		selectedAgentID = nil
	}

	public func loadOrgs() async {
		let session = session
		do {
			let orgs = try await client.orgs()
			guard isSignedIn, session == self.session else { return }
			self.orgs = orgs
			if selectedOrgID == nil || !orgs.contains(where: { $0.id == selectedOrgID }) {
				selectedOrgID = orgs.first?.id
			}
			await loadAgents()
		} catch {
			errorMessage = error.localizedDescription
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
			if !agents.contains(where: { $0.id == selectedAgentID }) { selectedAgentID = nil }
		} catch {
			errorMessage = error.localizedDescription
		}
	}
}
