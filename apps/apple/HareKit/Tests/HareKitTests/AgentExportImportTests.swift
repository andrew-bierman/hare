import Foundation
import Testing

@testable import HareKit

private actor ExportImportTransport: HTTPTransport {
	typealias Handler = @Sendable (URLRequest) async throws -> (Int, String)
	private let handler: Handler
	private(set) var requests: [URLRequest] = []

	init(_ handler: @escaping Handler) {
		self.handler = handler
	}

	nonisolated func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
		let (status, body) = try await respond(request)
		let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
		return (Data(body.utf8), response)
	}

	private func respond(_ request: URLRequest) async throws -> (Int, String) {
		requests.append(request)
		return try await handler(request)
	}
}

private let exportImportBase = URL(string: "https://hare.test")!

private func makeExportImportClient(
	_ handler: @escaping ExportImportTransport.Handler
) throws -> (APIClient, ExportImportTransport) {
	let store = InMemoryTokenStore()
	try store.save(TokenSet(accessToken: "tok_export", refreshToken: nil, expiresAt: .distantFuture))
	let transport = ExportImportTransport(handler)
	let client = APIClient(baseURL: exportImportBase, store: store, transport: transport)
	return (client, transport)
}

private let sampleDefinitionJSON = """
	{
		"schema": "hare.agent/v1",
		"host": "chat",
		"name": "Ops Assistant",
		"description": "Watches releases.",
		"model": {
			"id": "@cf/moonshotai/kimi-k2.6",
			"fallbackId": "@cf/google/gemma-4-26b-a4b-it",
			"reasoningEffort": "high",
			"requestTimeoutMs": 60000,
			"sessionAffinity": true,
			"sampling": {"temperature": 0.7}
		},
		"instructions": "Help with releases.",
		"memory": {"enabled": true, "maxTokens": 4000},
		"tools": {
			"toolSearch": true,
			"webSearch": true,
			"webFetch": false,
			"reminders": true,
			"historySearch": true,
			"workspace": false,
			"maxResultChars": 8000
		},
		"voice": {
			"enabled": true,
			"mode": "push-to-talk",
			"tts": {"model": "@cf/deepgram/aura-1", "speaker": "asteria"},
			"stt": {"model": "@cf/deepgram/flux"}
		},
		"limits": {"dailyCapUsd": 5},
		"timezone": "UTC",
		"mcp": {
			"servers": [
				{"name": "github", "url": "https://mcp.example.com/github", "approval": "ask"}
			]
		}
	}
	"""

private let samplePreviewJSON = """
	{
		"name": "Ops Assistant",
		"model": {
			"id": "@cf/moonshotai/kimi-k2.6",
			"fallbackId": "@cf/google/gemma-4-26b-a4b-it",
			"reasoningEffort": "high"
		},
		"voice": {
			"enabled": true,
			"ttsModel": "@cf/deepgram/aura-1",
			"sttModel": "@cf/deepgram/flux",
			"speaker": "asteria"
		},
		"tools": ["tool-search", "web-search", "reminders", "history-search"],
		"mcpServers": [
			{"name": "github", "url": "https://mcp.example.com/github", "approval": "ask"}
		],
		"capabilities": ["chat", "web", "reminders", "mcp-client", "voice"]
	}
	"""

private let sampleExportJSON = """
	{
		"format": "hare.agent-export",
		"version": 1,
		"exportedAt": "2026-12-28T00:00:00.000Z",
		"definition": \(sampleDefinitionJSON),
		"capabilities": ["chat", "web", "reminders", "mcp-client", "voice"],
		"droppedSubAgents": 2,
		"droppedWorkflowAgents": 1,
		"preview": \(samplePreviewJSON)
	}
	"""

private let samplePreviewResponseJSON = """
	{
		"definition": \(sampleDefinitionJSON),
		"notices": [
			{
				"kind": "model-swapped",
				"field": "model.id",
				"from": "old/model",
				"to": "@cf/moonshotai/kimi-k2.6"
			},
			{
				"kind": "setting-reset",
				"field": "model.reasoningEffort",
				"from": "max",
				"to": "provider-default"
			},
			{"kind": "subagents-dropped", "count": 2},
			{"kind": "workflow-agents-dropped", "count": 1},
			{"kind": "future-notice", "detail": {"count": 3}}
		],
		"capabilities": ["chat", "web", "reminders", "mcp-client", "voice"],
		"preview": \(samplePreviewJSON)
	}
	"""

private let sampleImportResponseJSON = """
	{
		"id": "agent_imported_1",
		"definition": \(sampleDefinitionJSON),
		"notices": [
			{"kind": "subagents-dropped", "count": 2}
		],
		"capabilities": ["chat", "web", "reminders", "mcp-client", "voice"],
		"preview": \(samplePreviewJSON)
	}
	"""

@Suite("Agent Export & Import")
struct AgentExportImportTests {
	// MARK: - Models and JSON

	@Test("Decodes an export envelope and round-trips its definition JSON")
	func decodesExportAndRoundTripsDefinition() throws {
		let export = try JSONDecoder().decode(
			AgentExportResponse.self, from: Data(sampleExportJSON.utf8))

		#expect(export.format == AgentExportFormat.identifier)
		#expect(export.version == 1)
		#expect(export.exportedAt == "2026-12-28T00:00:00.000Z")
		#expect(export.capabilities == ["chat", "web", "reminders", "mcp-client", "voice"])
		#expect(export.droppedSubAgents == 2)
		#expect(export.droppedWorkflowAgents == 1)
		#expect(export.preview.name == "Ops Assistant")
		#expect(export.preview.model.id == "@cf/moonshotai/kimi-k2.6")
		#expect(export.preview.model.fallbackId == "@cf/google/gemma-4-26b-a4b-it")
		#expect(export.preview.model.reasoningEffort == "high")
		#expect(export.preview.voice.enabled)
		#expect(export.preview.voice.ttsModel == "@cf/deepgram/aura-1")
		#expect(export.preview.voice.sttModel == "@cf/deepgram/flux")
		#expect(export.preview.voice.speaker == "asteria")
		#expect(export.preview.tools == ["tool-search", "web-search", "reminders", "history-search"])
		#expect(export.preview.mcpServers.map(\.name) == ["github"])
		#expect(export.preview.mcpServers.first?.approval == "ask")
		#expect(export.preview.capabilities == ["chat", "web", "reminders", "mcp-client", "voice"])
		#expect(export.definition["schema"]?.string == "hare.agent/v1")
		#expect(export.definition["tools"]?["webSearch"]?.bool == true)
		#expect(export.definition["mcp"]?["servers"]?.array?.count == 1)
		#expect(export.suggestedFilename == "ops-assistant.hare-agent.json")

		let encoded = try export.encodedJSONString()
		let compact = try export.encodedJSONString(pretty: false)
		let parsed = try #require(JSONValue.parse(encoded))
		#expect(parsed["format"]?.string == "hare.agent-export")
		#expect(parsed["version"]?.number == 1)
		#expect(parsed["definition"]?["name"]?.string == "Ops Assistant")
		#expect(parsed["definition"]?["model"]?["reasoningEffort"]?.string == "high")
		#expect(parsed["preview"]?["model"]?["id"]?.string == "@cf/moonshotai/kimi-k2.6")
		#expect(encoded.contains("https://mcp.example.com/github"))
		#expect(!compact.contains("\n"))

		let roundTripped = try JSONDecoder().decode(
			AgentExportResponse.self, from: JSONEncoder().encode(export))
		#expect(roundTripped == export)
		#expect(roundTripped.definition == export.definition)
	}

	@Test("Export filename slugs and format constants match the web format")
	func exportFormatSlugAndDefaults() {
		#expect(AgentExportFormat.identifier == "hare.agent-export")
		#expect(AgentExportFormat.version == 1)
		#expect(AgentExportFormat.slug("Ops Assistant") == "ops-assistant")
		#expect(AgentExportFormat.slug("  Release Prep!! ") == "release-prep")
		#expect(AgentExportFormat.slug("A/B Testing") == "a-b-testing")
		#expect(AgentExportFormat.slug("!!!") == "agent")

		let preview = AgentImportPreviewSummary(
			name: "Ops Assistant",
			model: .init(id: "m", fallbackId: "f", reasoningEffort: "low"),
			voice: .init(enabled: false, ttsModel: "", sttModel: "", speaker: ""),
			tools: [], mcpServers: [], capabilities: ["chat"])
		let export = AgentExportResponse(
			exportedAt: "now", definition: ["name": "Ops Assistant"], capabilities: ["chat"],
			droppedSubAgents: 0, droppedWorkflowAgents: 0, preview: preview)
		#expect(export.format == "hare.agent-export")
		#expect(export.version == 1)
	}

	@Test("Decodes every import preview notice, displays known and unknown kinds, and round-trips")
	func decodesImportPreviewNotices() throws {
		let preview = try JSONDecoder().decode(
			AgentImportPreviewResponse.self, from: Data(samplePreviewResponseJSON.utf8))

		#expect(preview.definition["name"]?.string == "Ops Assistant")
		#expect(preview.capabilities == ["chat", "web", "reminders", "mcp-client", "voice"])
		#expect(preview.preview.name == "Ops Assistant")
		#expect(preview.preview.mcpServers.map(\.url) == ["https://mcp.example.com/github"])
		#expect(preview.notices.count == 5)

		#expect(
			preview.notices[0]
				== .modelSwapped(
					field: "model.id", from: "old/model", to: "@cf/moonshotai/kimi-k2.6"))
		#expect(
			preview.notices[0].displayMessage
				== "model.id: old/model is not offered here, using @cf/moonshotai/kimi-k2.6 instead.")
		#expect(
			preview.notices[1]
				== .settingReset(field: "model.reasoningEffort", from: "max", to: "provider-default"))
		#expect(
			preview.notices[1].displayMessage
				== "model.reasoningEffort: max is not available on this model, using provider-default instead."
		)
		#expect(preview.notices[2] == .subagentsDropped(count: 2))
		#expect(
			preview.notices[2].displayMessage
				== "2 sub-agent link(s) will be dropped — they belong to another organization.")
		#expect(preview.notices[3] == .workflowAgentsDropped(count: 1))
		#expect(
			preview.notices[3].displayMessage
				== "1 workflow step(s) will run on the imported agent — the agents they name belong to another organization."
		)
		if case .unknown(let value) = preview.notices[4] {
			#expect(value["kind"]?.string == "future-notice")
			#expect(value["detail"]?["count"]?.number == 3)
		} else {
			Issue.record("Expected unknown notice to be preserved")
		}
		#expect(preview.notices[4].displayMessage.contains("future-notice"))

		let roundTripped = try JSONDecoder().decode(
			AgentImportPreviewResponse.self, from: JSONEncoder().encode(preview))
		#expect(roundTripped == preview)
		#expect(roundTripped.notices == preview.notices)
	}

	@Test("Malformed notices degrade to unknown instead of failing the whole preview")
	func malformedNoticeDoesNotFailPreview() throws {
		let json = """
			{
				"definition": {"name": "Ops"},
				"notices": [
					{"kind": "model-swapped", "field": "model.id"},
					{"kind": "subagents-dropped", "count": "two"},
					{"field": "missing-kind"}
				],
				"capabilities": ["chat"],
				"preview": {
					"name": "Ops",
					"model": {"id": "m", "fallbackId": "m", "reasoningEffort": "low"},
					"voice": {"enabled": false, "ttsModel": "", "sttModel": "", "speaker": ""},
					"tools": [],
					"mcpServers": [],
					"capabilities": ["chat"]
				}
			}
			"""
		let preview = try JSONDecoder().decode(AgentImportPreviewResponse.self, from: Data(json.utf8))
		#expect(preview.notices.count == 3)
		for notice in preview.notices {
			guard case .unknown = notice else {
				Issue.record("Expected malformed notice to decode as unknown")
				continue
			}
		}
	}

	@Test("Decodes an imported agent response")
	func decodesImportedAgentResponse() throws {
		let imported = try JSONDecoder().decode(
			AgentImportResponse.self, from: Data(sampleImportResponseJSON.utf8))
		#expect(imported.id == "agent_imported_1")
		#expect(imported.definition["name"]?.string == "Ops Assistant")
		#expect(imported.notices == [.subagentsDropped(count: 2)])
		#expect(imported.preview.name == "Ops Assistant")
		#expect(imported.capabilities.contains("chat"))

		let roundTripped = try JSONDecoder().decode(
			AgentImportResponse.self, from: JSONEncoder().encode(imported))
		#expect(roundTripped == imported)
	}

	@Test("Invalid JSON text is rejected before a network request")
	func invalidJSONTextIsRejectedLocally() {
		#expect(JSONValue.parse("not json") == nil)
		#expect(JSONValue.parse("{") == nil)
		#expect(JSONValue.parse("   ") == nil)
		#expect(JSONValue.parse(sampleExportJSON)?["format"]?.string == "hare.agent-export")
	}

	// MARK: - APIClient requests

	@Test("Export uses GET .../export with a bearer token")
	func exportAgentUsesGETWithBearerToken() async throws {
		let (client, transport) = try makeExportImportClient { request in
			#expect(request.httpMethod == "GET")
			#expect(
				request.url?.absoluteString
					== "https://hare.test/api/v1/orgs/org_1/agents/agent_1/export")
			#expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer tok_export")
			#expect(request.value(forHTTPHeaderField: "Accept") == "application/json")
			#expect(request.httpBody == nil)
			return (200, sampleExportJSON)
		}

		let export = try await client.exportAgent(orgId: "org_1", agentId: "agent_1")
		#expect(export.preview.name == "Ops Assistant")
		#expect(export.droppedSubAgents == 2)
		#expect(export.droppedWorkflowAgents == 1)
		#expect(export.definition["model"]?["id"]?.string == "@cf/moonshotai/kimi-k2.6")
		#expect(await transport.requests.count == 1)
	}

	@Test("Preview wraps the pasted export envelope in { definition } and posts to .../import/preview")
	func previewImportPostsDefinitionEnvelope() async throws {
		let envelope = try #require(JSONValue.parse(sampleExportJSON))
		let (client, transport) = try makeExportImportClient { request in
			#expect(request.httpMethod == "POST")
			#expect(
				request.url?.absoluteString
					== "https://hare.test/api/v1/orgs/org_1/agents/import/preview")
			#expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer tok_export")
			#expect(request.value(forHTTPHeaderField: "Content-Type") == "application/json")
			let data = try #require(request.httpBody)
			let body = try JSONDecoder().decode(JSONValue.self, from: data)
			#expect(body == ["definition": envelope])
			#expect(body["definition"]?["format"]?.string == "hare.agent-export")
			#expect(body["definition"]?["definition"]?["name"]?.string == "Ops Assistant")
			return (200, samplePreviewResponseJSON)
		}

		let preview = try await client.previewImport(orgId: "org_1", definition: envelope)
		#expect(preview.preview.name == "Ops Assistant")
		#expect(preview.notices.count == 5)
		#expect(preview.definition["name"]?.string == "Ops Assistant")
		#expect(await transport.requests.count == 1)
	}

	@Test("Import wraps a raw definition in { definition } and posts to .../import")
	func importAgentPostsRawDefinition() async throws {
		let envelope = try #require(JSONValue.parse(sampleExportJSON))
		let definition = try #require(envelope["definition"])
		let (client, transport) = try makeExportImportClient { request in
			#expect(request.httpMethod == "POST")
			#expect(
				request.url?.absoluteString
					== "https://hare.test/api/v1/orgs/org_1/agents/import")
			#expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer tok_export")
			#expect(request.value(forHTTPHeaderField: "Content-Type") == "application/json")
			let data = try #require(request.httpBody)
			let body = try JSONDecoder().decode(JSONValue.self, from: data)
			#expect(body == ["definition": definition])
			#expect(body["definition"]?["name"]?.string == "Ops Assistant")
			return (200, sampleImportResponseJSON)
		}

		let imported = try await client.importAgent(orgId: "org_1", definition: definition)
		#expect(imported.id == "agent_imported_1")
		#expect(imported.preview.name == "Ops Assistant")
		#expect(imported.notices == [.subagentsDropped(count: 2)])
		#expect(imported.definition["tools"]?["webSearch"]?.bool == true)
		#expect(await transport.requests.count == 1)
	}

	@Test("Export, preview and import surface the server's error message")
	func apiClientSurfacesServerErrors() async throws {
		let (client, _) = try makeExportImportClient { request in
			switch request.url?.path {
			case "/api/v1/orgs/org_1/agents/missing/export":
				return (
					404,
					#"{"error":"NOT_FOUND","message":"No such agent in this organization."}"#
				)
			case "/api/v1/orgs/org_1/agents/import/preview":
				return (
					400,
					#"{"error":"BAD_REQUEST","message":"Not a hare agent export: format: invalid."}"#
				)
			default:
				return (
					403,
					#"{"error":"FORBIDDEN","message":"Only owners and admins can import agents."}"#
				)
			}
		}

		await #expect(
			throws: APIError.server(
				status: 404, error: "NOT_FOUND",
				message: "No such agent in this organization.")
		) {
			try await client.exportAgent(orgId: "org_1", agentId: "missing")
		}
		await #expect(
			throws: APIError.server(
				status: 400, error: "BAD_REQUEST",
				message: "Not a hare agent export: format: invalid.")
		) {
			try await client.previewImport(orgId: "org_1", definition: ["format": "other"])
		}
		await #expect(
			throws: APIError.server(
				status: 403, error: "FORBIDDEN",
				message: "Only owners and admins can import agents.")
		) {
			try await client.importAgent(orgId: "org_1", definition: ["name": "Ops"])
		}
	}

	// MARK: - StubHareClient

	@Test("Stub client exports, previews and imports an agent as a new agent")
	func stubClientExportPreviewImportFlow() async throws {
		let client = StubHareClient(signedIn: true)

		let export = try await client.exportAgent(orgId: "org_personal", agentId: "agent_assistant")
		#expect(export.format == AgentExportFormat.identifier)
		#expect(export.version == AgentExportFormat.version)
		#expect(export.exportedAt == "2026-12-28T00:00:00.000Z")
		#expect(export.preview.name == "Assistant")
		#expect(export.preview.model.id == "@cf/moonshotai/kimi-k2.6")
		#expect(export.preview.model.fallbackId == "@cf/google/gemma-4-26b-a4b-it")
		#expect(export.preview.tools.contains("web-search"))
		#expect(export.preview.capabilities.contains("chat"))
		#expect(export.preview.capabilities.contains("web"))
		#expect(export.droppedSubAgents == 0)
		#expect(export.droppedWorkflowAgents == 0)
		#expect(export.suggestedFilename == "assistant.hare-agent.json")
		#expect(export.definition["schema"]?.string == "hare.agent/v1")

		let text = try export.encodedJSONString()
		let envelope = try #require(JSONValue.parse(text))
		let preview = try await client.previewImport(orgId: "org_personal", definition: envelope)
		#expect(preview.preview.name == "Assistant")
		#expect(preview.preview.model.id == "@cf/moonshotai/kimi-k2.6")
		#expect(preview.notices.isEmpty)
		#expect(preview.definition == export.definition)
		#expect(preview.capabilities == export.capabilities)

		var edited = try #require(export.definition.object)
		edited["name"] = "Imported Ops"
		let editedDefinition = JSONValue.object(edited)
		let editedPreview = try await client.previewImport(
			orgId: "org_personal", definition: editedDefinition)
		#expect(editedPreview.preview.name == "Imported Ops")

		let existingAgents = try await client.agents(orgId: "org_personal")
		let imported = try await client.importAgent(
			orgId: "org_personal", definition: editedDefinition)
		#expect(imported.id.hasPrefix("agent_imported_"))
		#expect(imported.preview.name == "Imported Ops")
		#expect(imported.definition["name"]?.string == "Imported Ops")
		#expect(imported.notices.isEmpty)

		let agents = try await client.agents(orgId: "org_personal")
		#expect(agents.count == existingAgents.count + 1)
		#expect(agents.first?.id == imported.id)
		#expect(agents.first?.name == "Imported Ops")
		#expect(agents.first?.modelId == "@cf/moonshotai/kimi-k2.6")
		#expect(agents.first?.status == .active)
	}

	@Test("Stub client rejects non-objects and invalid export envelopes")
	func stubClientRejectsInvalidImportInput() async throws {
		let client = StubHareClient(signedIn: true)
		await #expect(
			throws: APIError.server(
				status: 400, error: "BAD_REQUEST",
				message: "Import a JSON file with an agent definition.")
		) {
			try await client.previewImport(orgId: "org_personal", definition: "not an object")
		}
		await #expect(
			throws: APIError.server(
				status: 400, error: "BAD_REQUEST",
				message: "Not a hare agent export: format: invalid.")
		) {
			try await client.previewImport(
				orgId: "org_personal",
				definition: [
					"format": "something-else", "version": 1,
					"exportedAt": "2026-12-28T00:00:00.000Z", "definition": ["name": "Ops"],
				])
		}
		await #expect(
			throws: APIError.server(
				status: 400, error: "BAD_REQUEST",
				message: "Not a hare agent export: version: invalid.")
		) {
			try await client.importAgent(
				orgId: "org_personal",
				definition: [
					"format": "hare.agent-export", "version": 2,
					"exportedAt": "2026-12-28T00:00:00.000Z", "definition": ["name": "Ops"],
				])
		}
		await #expect(
			throws: APIError.server(
				status: 400, error: "BAD_REQUEST",
				message: "Exported definition is invalid.")
		) {
			try await client.importAgent(
				orgId: "org_personal",
				definition: [
					"format": "hare.agent-export", "version": 1,
					"exportedAt": "2026-12-28T00:00:00.000Z", "definition": "nope",
				])
		}
	}

	@Test("AgentImportNotice formats modelSwapped displayMessage clearly")
	func noticeDisplayMessageFormatsModelSwapped() {
		let notice = AgentImportNotice.modelSwapped(
			field: "model.id", from: "openai/gpt-4o", to: "@cf/moonshotai/kimi-k2.6")
		#expect(notice.displayMessage.contains("model.id"))
		#expect(notice.displayMessage.contains("openai/gpt-4o"))
		#expect(notice.displayMessage.contains("@cf/moonshotai/kimi-k2.6"))
	}
}
