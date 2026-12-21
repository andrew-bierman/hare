import Foundation

/// What the app needs from hare. The real client speaks the S0 contract (`/api/v1` and the agent
/// WebSocket); until then the app runs on `StubHareClient`.
public protocol HareClient: Sendable {
	func orgs() async throws -> [Org]
	func agents(orgId: Org.ID) async throws -> [Agent]
}

/// Fixed data for previews, tests, and the S1 scaffold.
public struct StubHareClient: HareClient {
	public static let sampleOrgs = [
		Org(id: "org_personal", name: "Personal"),
		Org(id: "org_team", name: "Team"),
	]
	public static let sampleAgents = [
		Agent(id: "agent_assistant", orgId: "org_personal", name: "Assistant", model: "@cf/moonshotai/kimi-k2.6"),
		Agent(id: "agent_notes", orgId: "org_personal", name: "Notes", model: "@cf/zai-org/glm-4.7-flash"),
		Agent(id: "agent_support", orgId: "org_team", name: "Support", model: "@cf/moonshotai/kimi-k2.6"),
	]

	public init() {}

	public func orgs() async throws -> [Org] { Self.sampleOrgs }

	public func agents(orgId: Org.ID) async throws -> [Agent] {
		Self.sampleAgents.filter { $0.orgId == orgId }
	}
}
