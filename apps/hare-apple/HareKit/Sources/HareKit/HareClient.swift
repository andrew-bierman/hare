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
	/// Opens the agent WebSocket for the signed-in member, with a fresh connect token.
	func openChat(orgId: Org.ID, agentId: Agent.ID) async throws -> any ChatSocket
	/// Opens a second socket to the same agent for a voice call, with its own fresh connect token.
	func openVoice(orgId: Org.ID, agentId: Agent.ID) async throws -> any VoiceSocket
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

	public func openChat(orgId: Org.ID, agentId: Agent.ID) async throws -> any ChatSocket {
		StubChatSocket()
	}

	public func openVoice(orgId: Org.ID, agentId: Agent.ID) async throws -> any VoiceSocket {
		throw URLError(.unsupportedURL)
	}
}

/// A socket that answers every message with a short canned reply, for previews.
public actor StubChatSocket: ChatSocket {
	private var inbox: [String] = []
	private var waiter: CheckedContinuation<String, any Error>?
	private var closed = false

	public init() {
		inbox = [
			#"{"type":"cf_agent_identity","name":"stub","agent":"hare-chat"}"#,
			#"{"type":"cf_agent_chat_messages","messages":[]}"#,
		]
	}

	public func send(_ text: String) async throws {
		guard let frame = JSONValue.parse(text), frame["type"] == "cf_agent_use_chat_request", let id = frame["id"] else { return }
		let chunks: [JSONValue] = [
			["type": "start", "messageId": .string(UUID().uuidString)], ["type": "start-step"],
			["type": "text-start", "id": "t"], ["type": "text-delta", "id": "t", "delta": "Hello from the **stub** agent."],
			["type": "text-end", "id": "t"], ["type": "finish-step"], ["type": "finish", "finishReason": "stop"],
		]
		for chunk in chunks {
			deliver(JSONValue.object(["type": "cf_agent_use_chat_response", "id": id, "body": .string(chunk.jsonString), "done": false]).jsonString)
		}
		deliver(JSONValue.object(["type": "cf_agent_use_chat_response", "id": id, "body": "", "done": true]).jsonString)
	}

	public func receive() async throws -> String {
		if !inbox.isEmpty { return inbox.removeFirst() }
		if closed { throw URLError(.networkConnectionLost) }
		return try await withCheckedThrowingContinuation { waiter = $0 }
	}

	public nonisolated func close() {
		Task { await shut() }
	}

	private func shut() {
		closed = true
		waiter?.resume(throwing: URLError(.networkConnectionLost))
		waiter = nil
	}

	private func deliver(_ text: String) {
		if let waiter {
			self.waiter = nil
			waiter.resume(returning: text)
		} else {
			inbox.append(text)
		}
	}
}
