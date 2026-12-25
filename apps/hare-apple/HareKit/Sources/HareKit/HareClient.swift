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
	/// Live runs, recent outcomes and totals over the last `days` days (`GET /api/v1/orgs/{orgId}/activity`).
	func activity(orgId: Org.ID, days: Int) async throws -> Activity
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
	public func activity(orgId: Org.ID, days: Int) async throws -> Activity {
		throw URLError(.unsupportedURL)
	}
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

	/// One MCP server in each state a member can act on, for the connected apps UI.
	public static let sampleMcpServers = [
		McpServerStatus(name: "github", url: "https://mcp.example.com/github", state: .ready),
		McpServerStatus(
			name: "linear", url: "https://mcp.example.com/linear", state: .authenticating,
			authUrl: "https://login.example.com/authorize"),
		McpServerStatus(
			name: "sentry", url: "https://mcp.example.com/sentry", state: .failed, error: "Connection timed out."),
		McpServerStatus(name: "legacy", url: "http://mcp.example.com/legacy", state: .rejected, error: "Use https."),
	]

	/// A short thread with a tool call, a list and code, for the transcript UI.
	public static let sampleThread = [
		UIMessage.user("What changed in the release, and is anything still failing?", id: "stub-1"),
		UIMessage(id: "stub-2", role: .assistant, parts: [
			["type": "reasoning", "text": "Look at the release notes first."],
			["type": "tool-web_search", "toolCallId": "call-1", "state": "output-available", "input": [:], "output": [:]],
			["type": "text", "text": """
				Three things changed in **0.4**:

				- Voice calls reconnect after a dropped network.
				- Reminders use the agent's own timezone.
				- Settings load from the server.

				One check still fails. Run it again with:

				```sh
				bun run test apps/hare-agents
				```
				"""],
		]),
		UIMessage.user("Send the summary to the team.", id: "stub-3"),
		UIMessage(id: "stub-4", role: .assistant, parts: [
			["type": "text", "text": "I can post it once you approve."],
			["type": "tool-send_message", "toolCallId": "call-2", "state": "approval-requested", "input": [:],
				"approval": ["id": "approval-1"]],
		]),
	]

	private var signedIn: Bool

	private let schema: JSONValue
	private let deleteAccountFails: Bool
	private let mcpServers: [McpServerStatus]
	private let stubActivity: StubActivity
	private let firstReplyFails: Bool
	private let thread: [UIMessage]

	public init(
		signedIn: Bool = false, schema: JSONValue = [:], deleteAccountFails: Bool = false,
		mcpServers: [McpServerStatus] = [], activity: StubActivity = .empty, firstReplyFails: Bool = false,
		thread: [UIMessage] = []
	) {
		self.signedIn = signedIn
		self.schema = schema
		self.deleteAccountFails = deleteAccountFails
		self.mcpServers = mcpServers
		stubActivity = activity
		self.firstReplyFails = firstReplyFails
		self.thread = thread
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

	public func activity(orgId: Org.ID, days: Int) async throws -> Activity {
		switch stubActivity {
		case .unsupported: throw APIError.server(status: 404, error: "NOT_FOUND", message: "Not found.")
		case .sample where orgId == Self.sampleOrgs[0].id: .sample()
		case .sample, .empty: Activity(days: days)
		}
	}

	public func connectToken(orgId: Org.ID, agentId: Agent.ID) async throws -> ConnectToken {
		ConnectToken(token: "stub", agent: "hare-chat", name: "\(agentId).stub")
	}

	public func openChat(orgId: Org.ID, agentId: Agent.ID) async throws -> any ChatSocket {
		StubChatSocket(mcpServers: mcpServers, firstReplyFails: firstReplyFails, thread: thread)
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
				"sampling": ["temperature": 0.7],
			],
			"instructions": "You are a helpful assistant.",
			"memory": ["enabled": true, "maxTokens": 4000],
			"tools": ["toolSearch": true, "webSearch": true, "webFetch": true, "reminders": true, "historySearch": true,
				"workspace": false, "maxResultChars": 8000],
			"voice": [
				"tts": ["model": "@cf/deepgram/aura-1", "speaker": "asteria"], "stt": ["model": "@cf/deepgram/flux"],
			],
			"limits": ["dailyCapUsd": 5], "timezone": "UTC", "mcp": ["servers": []],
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
		let custom: JSONValue = [
			"label": "Custom Model", "placeholder": "provider/model", "hint": "Runs on your organization's own key.",
		]
		let speech: [JSONValue] = [
			["value": "@cf/deepgram/aura-1", "label": "aura-1", "detail": .null],
			["value": "openai/tts-1", "label": "tts-1", "detail": "Runs on your organization's own OpenAI key"],
		]
		let transcription: [JSONValue] = [
			["value": "@cf/deepgram/flux", "label": "flux", "detail": .null],
			["value": "openai/whisper-1", "label": "whisper-1", "detail": "Needs an active OpenAI key for this organization"],
		]
		let speakers: JSONValue = [
			"path": "/definition/voice/tts/model",
			"options": [
				"@cf/deepgram/aura-1": [["value": "asteria", "label": "asteria"], ["value": "luna", "label": "luna"]],
				"openai/tts-1": [["value": "alloy", "label": "alloy"], ["value": "nova", "label": "nova"]],
			],
		]
		let speakerResets: JSONValue = [
			"path": "/definition/voice/tts/speaker",
			"options": ["@cf/deepgram/aura-1": ["asteria", "luna"], "openai/tts-1": ["alloy", "nova"]],
		]
		let serverFields: [JSONValue] = [
			["key": "name", "label": "Name", "kind": "text"],
			["key": "url", "label": "Url", "kind": "text"],
			["key": "transport", "label": "Transport", "kind": "choice", "options": ["auto", "sse", "streamable-http"]],
		]
		let servers = field("ListEditor", "mcp.servers", "Servers", ["maxItems": 10, "itemFields": .array(serverFields)])
		let spec: JSONValue = [
			"root": "settings",
			"elements": [
				"settings": ["type": "Form", "props": ["title": "Settings", "canEdit": .bool(read.canEdit),
					"pages": [["id": "page-model", "title": "Model"], ["id": "page-chat", "title": "Chat"],
						["id": "page-tools", "title": "Tools"], ["id": "page-voice", "title": "Voice"],
						["id": "page-mcp", "title": "MCP"]]],
					"children": ["page-model", "page-chat", "page-tools", "page-voice", "page-mcp"]],
				"page-model": ["type": "Page", "props": ["title": "Model"],
					"children": ["section-model-0", "section-model-1", "section-model-2"]],
				"section-model-0": ["type": "Section", "props": ["title": "Model", "footer": "Priced from the live catalog."],
					"children": ["model.id", "model.requestTimeoutMs", "model.sessionAffinity"]],
				"model.id": field("Picker", "model.id", "Chat model", ["options": .array(chat), "custom": custom]),
				"model.requestTimeoutMs": field("Stepper", "model.requestTimeoutMs", "Request timeout (seconds)",
					["min": 1000, "max": 300_000, "step": 5, "scale": 1000, "integer": true]),
				"model.sessionAffinity": field("Toggle", "model.sessionAffinity", "Session affinity"),
				"section-model-1": ["type": "Section", "props": ["title": "Sampling", "footer": "Applies from the next turn."],
					"children": ["model.sampling.temperature"]],
				"model.sampling.temperature": field("Stepper", "model.sampling.temperature", "Temperature",
					["min": 0, "max": 2, "step": 0.1, "scale": 1, "integer": false]),
				"section-model-2": ["type": "Section", "props": ["title": "Agent", "footer": .null],
					"children": ["name", "description"]],
				"name": field("TextField", "name", "Name", ["multiline": false]),
				"description": field("TextField", "description", "Description", ["multiline": true]),
				"page-chat": ["type": "Page", "props": ["title": "Chat"], "children": ["section-chat-0"]],
				"section-chat-0": ["type": "Section", "props": ["title": "Instructions", "footer": .null],
					"children": ["instructions", "memory.enabled"]],
				"instructions": field("TextField", "instructions", "Standing instructions", ["multiline": true]),
				"memory.enabled": field("Toggle", "memory.enabled", "Memory"),
				"page-tools": ["type": "Page", "props": ["title": "Tools"], "children": ["section-tools-0"]],
				"section-tools-0": ["type": "Section", "props": ["title": "Tools", "footer": .null],
					"children": ["tools.webSearch", "tools.future"]],
				"tools.webSearch": field("Toggle", "tools.webSearch", "Web search"),
				"tools.future": ["type": "FutureWidget", "props": ["label": "Something newer"]],
				"page-voice": ["type": "Page", "props": ["title": "Voice"], "children": ["section-voice-0"]],
				"section-voice-0": ["type": "Section", "props": ["title": "Voice", "footer": .null],
					"children": ["voice.tts.model", "voice.tts.speaker", "voice.stt.model"]],
				"voice.tts.model": field("Picker", "voice.tts.model", "Text to speech",
					["options": .array(speech), "custom": custom, "resets": speakerResets]),
				"voice.tts.speaker": field("Picker", "voice.tts.speaker", "Speaker",
					["options": [], "optionsBy": speakers, "textWhenUnlisted": true]),
				"voice.stt.model": field("Picker", "voice.stt.model", "Speech to text",
					["options": .array(transcription), "custom": custom]),
				"page-mcp": ["type": "Page", "props": ["title": "MCP"], "children": ["section-mcp-0"]],
				"section-mcp-0": ["type": "Section", "props": ["title": "MCP servers", "footer": .null],
					"children": ["mcp.servers"]],
				"mcp.servers": servers,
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

/// A socket that answers every message with a short canned reply, for previews. It also answers the memory
/// and MCP callables; any other call goes unanswered.
public actor StubChatSocket: ChatSocket {
	private var inbox: [String] = []
	private var waiter: CheckedContinuation<String, any Error>?
	private var closed = false
	private var memory = ""
	private var mcpServers: [McpServerStatus]

	/// Whether the next reply fails, as a provider error does. Only the first one can.
	private var nextReplyFails: Bool

	public init(mcpServers: [McpServerStatus] = [], firstReplyFails: Bool = false, thread: [UIMessage] = []) {
		self.mcpServers = mcpServers
		nextReplyFails = firstReplyFails
		inbox = [
			#"{"type":"cf_agent_identity","name":"stub","agent":"hare-chat"}"#,
			JSONValue.object(["type": "cf_agent_chat_messages", "messages": .array(thread.map(\.json))]).jsonString,
		]
	}

	public func send(_ text: String) async throws {
		guard let frame = JSONValue.parse(text), let id = frame["id"] else { return }
		if frame["type"] == "rpc" {
			answer(id: id, method: frame["method"]?.string ?? "", argument: frame["args"]?.array?.first?.string ?? "")
			return
		}
		guard frame["type"] == "cf_agent_use_chat_request" else { return }
		if nextReplyFails {
			nextReplyFails = false
			deliver(JSONValue.object([
				"type": "cf_agent_use_chat_response", "id": id, "body": "The stub model failed.", "error": true, "done": true,
			]).jsonString)
			return
		}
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

	private func answer(id: JSONValue, method: String, argument: String) {
		switch method {
		case "getMemory":
			reply(to: id, with: .string(memory))
		case "setMemory":
			memory = argument
			reply(to: id, with: .string(memory))
		case "getMcpStatus":
			reply(to: id, with: .array(mcpServers.map(Self.json)))
		case "connectMcpServer":
			// Retrying the failed server works; restarting any other one fails, so both outcomes can be shown.
			guard let index = mcpServers.firstIndex(where: { $0.name == argument }), mcpServers[index].state == .failed else {
				deliver(JSONValue.object([
					"type": "rpc", "id": id, "success": false, "error": "The server did not answer.",
				]).jsonString)
				return
			}
			let connected = McpServerStatus(name: argument, url: mcpServers[index].url, state: .ready)
			mcpServers[index] = connected
			reply(to: id, with: Self.json(connected))
		default:
			break
		}
	}

	private func reply(to id: JSONValue, with result: JSONValue) {
		deliver(JSONValue.object(["type": "rpc", "id": id, "success": true, "done": true, "result": result]).jsonString)
	}

	private static func json(_ status: McpServerStatus) -> JSONValue {
		[
			"name": .string(status.name), "url": .string(status.url), "state": .string(status.state.rawValue),
			"authUrl": status.authUrl.map { JSONValue.string($0) } ?? .null,
			"error": status.error.map { JSONValue.string($0) } ?? .null,
		]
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
