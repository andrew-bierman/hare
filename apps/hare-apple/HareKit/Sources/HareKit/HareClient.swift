import Foundation

/// Opens the system web sign-in at `url` and returns the callback URL with the given scheme. The app
/// passes SwiftUI's `WebAuthenticationSession` (`ASWebAuthenticationSession`); tests pass a fake.
public typealias WebAuthenticate = @Sendable (_ url: URL, _ callbackScheme: String) async throws -> URL

/// What the app needs from hare: sign-in, then the S0 contract (`/api/v1`).
public protocol HareClient: Sendable {
	/// Whether a stored sign-in exists (tokens in the Keychain).
	func hasSession() async -> Bool
	func signIn(using authenticate: WebAuthenticate) async throws
	/// Verifies a native Apple credential with hare-web and exchanges it for API tokens.
	func signInWithApple(_ credential: AppleSignInCredential) async throws
	func signOut() async
	/// Permanently deletes the signed-in account (`DELETE /api/v1/me`) and clears the local sign-in.
	func deleteAccount() async throws
	func orgs() async throws -> [Org]
	/// The signed-in user (`GET /api/v1/me`), for the Account screen.
	func currentUser() async throws -> Me.User?
	func agents(orgId: Org.ID) async throws -> [Agent]
	func connectToken(orgId: Org.ID, agentId: Agent.ID) async throws -> ConnectToken
	/// Opens the agent WebSocket for the signed-in member, with a fresh connect token.
	func openChat(orgId: Org.ID, agentId: Agent.ID) async throws -> any ChatSocket
	/// Opens a second socket to the same agent for a voice call, with its own fresh connect token.
	func openVoice(orgId: Org.ID, agentId: Agent.ID) async throws -> any VoiceSocket
	func catalog(_ kind: CatalogKind) async throws -> [CatalogModel]
	/// The published definition JSON Schema (input) that the settings form is built from.
	func definitionSchema() async throws -> JSONValue
	func agentDefinition(orgId: Org.ID, agentId: Agent.ID) async throws -> AgentDefinitionResponse
	/// The settings screen as a json-render spec (J1), with the effective values as its state.
	func settingsSpec(orgId: Org.ID, agentId: Agent.ID) async throws -> SettingsSpecResponse
	/// Saves `definition` as the agent's new active version; the server validates it as web settings do.
	func saveVersion(orgId: Org.ID, agentId: Agent.ID, definition: JSONValue) async throws -> SaveVersionResponse
	/// Reports a message in a conversation for moderation review (`POST /api/v1/reports`).
	func reportMessage(
		conversationId: Agent.ID, messageId: String, reason: String, details: String?
	) async throws -> ReportMessageResponse
}

extension HareClient {
	public func currentUser() async throws -> Me.User? { nil }
	public func deleteAccount() async throws { throw URLError(.unsupportedURL) }
	public func settingsSpec(orgId: Org.ID, agentId: Agent.ID) async throws -> SettingsSpecResponse {
		throw URLError(.unsupportedURL)
	}
	public func reportMessage(
		conversationId: Agent.ID, messageId: String, reason: String, details: String?
	) async throws -> ReportMessageResponse {
		throw URLError(.unsupportedURL)
	}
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

	private let schema: JSONValue
	private let deleteAccountFails: Bool

	public init(signedIn: Bool = false, schema: JSONValue = [:], deleteAccountFails: Bool = false) {
		self.signedIn = signedIn
		self.schema = schema
		self.deleteAccountFails = deleteAccountFails
	}

	public func hasSession() async -> Bool { signedIn }
	public func signIn(using authenticate: WebAuthenticate) async throws { signedIn = true }
	public func signInWithApple(_ credential: AppleSignInCredential) async throws { signedIn = true }
	public func signOut() async { signedIn = false }
	public func deleteAccount() async throws {
		if deleteAccountFails {
			throw APIError.server(status: 500, error: "INTERNAL", message: "Could not delete your account.")
		}
		signedIn = false
	}
	public func orgs() async throws -> [Org] { Self.sampleOrgs }
	public func currentUser() async throws -> Me.User? {
		Me.User(id: "user_stub", name: "Ada Lovelace", email: "ada@example.com", image: nil)
	}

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

	public static let sampleCatalog: [CatalogKind: [CatalogModel]] = [
		.chat: [
			CatalogModel(
				id: "@cf/moonshotai/kimi-k2.6", label: "kimi-k2.6", price: ["input": 600_000, "output": 2_500_000],
				contextWindow: 256_000, efforts: ["low", "medium", "high"]),
			CatalogModel(
				id: "@cf/google/gemma-4-26b-a4b-it", label: "gemma-4-26b-a4b-it",
				price: ["input": 100_000, "output": 300_000], contextWindow: 128_000),
		],
		.tts: [
			CatalogModel(
				id: "@cf/deepgram/aura-1", label: "aura-1", price: ["per 1k characters": 15000],
				voices: ["asteria", "luna"]),
		],
		.stt: [CatalogModel(id: "@cf/deepgram/flux", label: "flux", price: ["per audio minute": 5200])],
	]

	private var versions: [Agent.ID: (Int, JSONValue)] = [:]

	public func catalog(_ kind: CatalogKind) async throws -> [CatalogModel] {
		Self.sampleCatalog[kind] ?? []
	}

	/// The definition schema to build the form from; empty (every row read-only) unless one is given.
	public func definitionSchema() async throws -> JSONValue { schema }

	public func agentDefinition(orgId: Org.ID, agentId: Agent.ID) async throws -> AgentDefinitionResponse {
		let agent = Self.sampleAgents[orgId]?.first { $0.id == agentId }
		let (version, definition) = versions[agentId] ?? (1, [
			"schema": "hare.agent/v1", "host": "chat", "name": .string(agent?.name ?? agentId), "description": "",
			"model": [
				"id": .string(agent?.modelId ?? "@cf/moonshotai/kimi-k2.6"), "fallbackId": "@cf/google/gemma-4-26b-a4b-it",
				"reasoningEffort": "provider-default", "requestTimeoutMs": 60000, "sessionAffinity": true,
			],
			"instructions": "You are a helpful assistant.",
			"memory": ["enabled": true, "maxTokens": 4000],
			"tools": ["toolSearch": true, "webSearch": true, "webFetch": true, "reminders": true, "historySearch": true,
				"workspace": false, "maxResultChars": 8000],
			"limits": ["dailyCapUsd": 5], "timezone": "UTC",
		])
		let canEdit = Self.sampleOrgs.first { $0.id == orgId }?.role != .member
		return AgentDefinitionResponse(
			agent: .init(id: agentId, name: agent?.name ?? agentId, version: version), canEdit: canEdit,
			definition: definition, sent: .init(model: "low", fallback: "provider-default"))
	}

	/// A small spec in the hare catalog's shape, over the stub definition, for previews and tests.
	public func settingsSpec(orgId: Org.ID, agentId: Agent.ID) async throws -> SettingsSpecResponse {
		let read = try await agentDefinition(orgId: orgId, agentId: agentId)
		func field(_ type: String, _ path: String, _ label: String, _ extra: [String: JSONValue] = [:]) -> JSONValue {
			var props: [String: JSONValue] = [
				"label": .string(label), "hint": .null, "disabled": .bool(!read.canEdit),
				"value": ["$bindState": .string("/definition/" + path.replacingOccurrences(of: ".", with: "/"))],
			]
			props.merge(extra) { $1 }
			return ["type": .string(type), "props": .object(props)]
		}
		let chat: [JSONValue] = (Self.sampleCatalog[.chat] ?? []).map {
			["value": .string($0.id), "label": .string($0.label), "detail": .string(Price.chat($0))]
		}
		let spec: JSONValue = [
			"root": "settings",
			"elements": [
				"settings": ["type": "Form", "props": ["title": "Settings", "canEdit": .bool(read.canEdit),
					"pages": [["id": "page-model", "title": "Model"], ["id": "page-tools", "title": "Tools"]]],
					"children": ["page-model", "page-tools"]],
				"page-model": ["type": "Page", "props": ["title": "Model"], "children": ["section-model-0", "section-model-1"]],
				"section-model-0": ["type": "Section", "props": ["title": "Model", "footer": "Priced from the live catalog."],
					"children": ["model.id", "model.requestTimeoutMs", "model.sessionAffinity"]],
				"model.id": field("Picker", "model.id", "Chat model", ["options": .array(chat)]),
				"model.requestTimeoutMs": field("Stepper", "model.requestTimeoutMs", "Request timeout (seconds)",
					["min": 1000, "max": 300_000, "step": 5, "scale": 1000, "integer": true]),
				"model.sessionAffinity": field("Toggle", "model.sessionAffinity", "Session affinity"),
				"section-model-1": ["type": "Section", "props": ["title": "Agent", "footer": .null],
					"children": ["name", "description"]],
				"name": field("TextField", "name", "Name", ["multiline": false]),
				"description": field("TextField", "description", "Description", ["multiline": true]),
				"page-tools": ["type": "Page", "props": ["title": "Tools"], "children": ["section-tools-0"]],
				"section-tools-0": ["type": "Section", "props": ["title": "Tools", "footer": .null],
					"children": ["tools.webSearch", "tools.future"]],
				"tools.webSearch": field("Toggle", "tools.webSearch", "Web search"),
				"tools.future": ["type": "FutureWidget", "props": ["label": "Something newer"]],
			],
			"state": ["definition": read.definition],
		]
		return SettingsSpecResponse(
			agent: .init(id: agentId, name: read.agent.name, versionNumber: read.agent.versionNumber), canEdit: read.canEdit,
			spec: spec)
	}

	public func saveVersion(orgId: Org.ID, agentId: Agent.ID, definition: JSONValue) async throws -> SaveVersionResponse {
		let next = (versions[agentId]?.0 ?? 1) + 1
		versions[agentId] = (next, definition)
		return SaveVersionResponse(versionId: "v\(next)", versionNumber: next)
	}

	public func reportMessage(
		conversationId: Agent.ID, messageId: String, reason: String, details: String?
	) async throws -> ReportMessageResponse {
		ReportMessageResponse(
			id: "report_stub", status: "open", messageId: messageId, conversationId: conversationId,
			createdAt: "2026-12-21T00:00:00.000Z")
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
