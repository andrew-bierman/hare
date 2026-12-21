import Foundation

/// Opens the system web sign-in at `url` and returns the callback URL with the given scheme. The app
/// passes SwiftUI's `WebAuthenticationSession` (`ASWebAuthenticationSession`); tests pass a fake.
public typealias WebAuthenticate = @Sendable (_ url: URL, _ callbackScheme: String) async throws -> URL

/// What the app needs from hare: sign-in, then the S0 contract (`/api/v1`).
public protocol HareClient: Sendable {
	/// Whether a stored sign-in exists (tokens in the Keychain).
	func hasSession() async -> Bool
	func signIn(using authenticate: WebAuthenticate) async throws
	func signOut() async
	func orgs() async throws -> [Org]
	func agents(orgId: Org.ID) async throws -> [Agent]
	func connectToken(orgId: Org.ID, agentId: Agent.ID) async throws -> ConnectToken
}

/// Fixed data for previews and tests.
public actor StubHareClient: HareClient {
	public static let sampleOrgs = [
		Org(id: "org_personal", name: "Personal", slug: "personal", role: .owner),
		Org(id: "org_team", name: "Team", slug: "team", role: .member),
	]
	public static let sampleAgents: [Org.ID: [Agent]] = [
		"org_personal": [
			Agent(id: "agent_assistant", name: "Assistant", templateId: "assistant", modelId: "@cf/moonshotai/kimi-k2.6"),
			Agent(id: "agent_notes", name: "Notes", templateId: "assistant", modelId: "@cf/zai-org/glm-4.7-flash"),
		],
		"org_team": [
			Agent(id: "agent_support", name: "Support", templateId: "assistant", modelId: nil),
		],
	]

	private var signedIn: Bool

	public init(signedIn: Bool = false) {
		self.signedIn = signedIn
	}

	public func hasSession() async -> Bool { signedIn }
	public func signIn(using authenticate: WebAuthenticate) async throws { signedIn = true }
	public func signOut() async { signedIn = false }
	public func orgs() async throws -> [Org] { Self.sampleOrgs }

	public func agents(orgId: Org.ID) async throws -> [Agent] {
		Self.sampleAgents[orgId] ?? []
	}

	public func connectToken(orgId: Org.ID, agentId: Agent.ID) async throws -> ConnectToken {
		ConnectToken(token: "stub", agent: "hare-chat", name: "\(agentId).stub")
	}
}
