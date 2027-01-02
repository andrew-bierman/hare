import Foundation
import Testing

@testable import HareKit

private actor AgentWebhookTransport: HTTPTransport {
	typealias Handler = @Sendable (URLRequest) async throws -> (Int, String)
	private let handler: Handler
	private(set) var requests: [URLRequest] = []

	init(_ handler: @escaping Handler) {
		self.handler = handler
	}

	nonisolated func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
		let (status, body) = try await respond(request)
		let response = HTTPURLResponse(
			url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
		return (Data(body.utf8), response)
	}

	private func respond(_ request: URLRequest) async throws -> (Int, String) {
		requests.append(request)
		return try await handler(request)
	}
}

private let webhookBase = URL(string: "https://hare.test")!

private func makeWebhookClient(
	_ handler: @escaping AgentWebhookTransport.Handler
) throws -> (APIClient, AgentWebhookTransport) {
	let store = InMemoryTokenStore()
	try store.save(TokenSet(accessToken: "tok_webhook", refreshToken: nil, expiresAt: .distantFuture))
	let transport = AgentWebhookTransport(handler)
	let client = APIClient(baseURL: webhookBase, store: store, transport: transport)
	return (client, transport)
}

/// In-memory implementation of the four webhook routes, matching `packages/core/src/webhooks.ts`.
private actor FakeWebhookBackend {
	private var endpoint: AgentWebhook = .unconfigured
	private var nextSecretNumber = 1

	func handle(_ request: URLRequest) throws -> (Int, String) {
		let path = request.url?.path ?? ""
		let method = request.httpMethod ?? "GET"
		guard path == "/api/v1/orgs/org_1/agents/agent_1/webhook" else {
			return (404, #"{"error":"NOT_FOUND","message":"Agent not found."}"#)
		}
		switch method {
		case "GET":
			return (200, try Self.encode(endpoint))
		case "POST":
			let existing = endpoint
			let createdEndpoint: AgentWebhook
			if existing.configured, let existingID = existing.endpointId {
				createdEndpoint = AgentWebhook(
					configured: true,
					endpointId: existingID,
					url: existing.url,
					enabled: existing.enabled,
					targetUserId: existing.targetUserId,
					createdAt: existing.createdAt,
					updatedAt: "2026-12-29T00:00:00.000Z",
					lastReceivedAt: existing.lastReceivedAt,
					lastStatus: existing.lastStatus)
			} else {
				createdEndpoint = AgentWebhook(
					configured: true,
					endpointId: "wh_1",
					url: "https://hare.test/hooks/agents/agent_1/wh_1",
					enabled: true,
					targetUserId: "user_1",
					createdAt: "2026-12-28T00:00:00.000Z",
					updatedAt: "2026-12-28T00:00:00.000Z")
			}
			endpoint = createdEndpoint
			let secret = "whsec_test_\(nextSecretNumber)"
			nextSecretNumber += 1
			return (
				200,
				try Self.encode(AgentWebhookCreated(endpoint: createdEndpoint, secret: secret))
			)
		case "PATCH":
			guard let body = request.httpBody else {
				return (400, #"{"error":"BAD_REQUEST","message":"Missing request body."}"#)
			}
			let input = try JSONDecoder().decode(AgentWebhookEnabledInput.self, from: body)
			guard endpoint.configured else {
				return (404, #"{"error":"NOT_FOUND","message":"Webhook endpoint not found."}"#)
			}
			let updated = endpoint.settingEnabled(input.enabled)
			endpoint = updated
			return (200, try Self.encode(updated))
		case "DELETE":
			let deleted = endpoint.configured
			endpoint = .unconfigured
			return (200, try Self.encode(DeleteAgentWebhookResponse(deleted: deleted)))
		default:
			return (405, #"{"error":"METHOD_NOT_ALLOWED","message":"Method not allowed."}"#)
		}
	}

	private static func encode<T: Encodable>(_ value: T) throws -> String {
		String(decoding: try JSONEncoder().encode(value), as: UTF8.self)
	}
}

@Suite("Agent Webhooks")
struct AgentWebhookTests {
	private static let configuredJSON = """
		{
			"configured": true,
			"endpointId": "wh_1",
			"url": "https://hare.test/hooks/agents/agent_1/wh_1",
			"enabled": true,
			"targetUserId": "user_1",
			"createdAt": "2026-12-28T00:00:00.000Z",
			"updatedAt": "2026-12-28T00:00:00.000Z",
			"lastReceivedAt": "2026-12-28T01:00:00.000Z",
			"lastStatus": "accepted"
		}
		"""

	private static let unconfiguredJSON = """
		{
			"configured": false,
			"endpointId": null,
			"url": null,
			"enabled": false,
			"targetUserId": null,
			"createdAt": null,
			"updatedAt": null,
			"lastReceivedAt": null,
			"lastStatus": null
		}
		"""

	private static let createdJSON = """
		{
			"configured": true,
			"endpointId": "wh_1",
			"url": "https://hare.test/hooks/agents/agent_1/wh_1",
			"enabled": true,
			"targetUserId": "user_1",
			"createdAt": "2026-12-28T00:00:00.000Z",
			"updatedAt": "2026-12-28T00:00:00.000Z",
			"lastReceivedAt": null,
			"lastStatus": null,
			"secret": "whsec_once"
		}
		"""

	@Test("Decodes configured, unconfigured, and newer-server webhook states")
	func decodesWebhookStates() throws {
		let configured = try JSONDecoder().decode(
			AgentWebhook.self, from: Data(Self.configuredJSON.utf8))
		#expect(configured.configured)
		#expect(configured.endpointId == "wh_1")
		#expect(configured.url == "https://hare.test/hooks/agents/agent_1/wh_1")
		#expect(configured.enabled)
		#expect(configured.targetUserId == "user_1")
		#expect(configured.createdAt == "2026-12-28T00:00:00.000Z")
		#expect(configured.updatedAt == "2026-12-28T00:00:00.000Z")
		#expect(configured.lastReceivedAt == "2026-12-28T01:00:00.000Z")
		#expect(configured.lastStatus == .accepted)

		let unconfigured = try JSONDecoder().decode(
			AgentWebhook.self, from: Data(Self.unconfiguredJSON.utf8))
		#expect(unconfigured == .unconfigured)
		#expect(!unconfigured.configured)
		#expect(unconfigured.endpointId == nil)
		#expect(unconfigured.url == nil)
		#expect(!unconfigured.enabled)
		#expect(unconfigured.lastStatus == nil)

		let newer = Self.configuredJSON.replacingOccurrences(
			of: "\"lastStatus\": \"accepted\"", with: "\"lastStatus\": \"queued\"")
		let unknown = try JSONDecoder().decode(AgentWebhook.self, from: Data(newer.utf8))
		#expect(unknown.lastStatus == .unknown("queued"))

		for status in ["accepted", "duplicate", "rejected"] {
			let json = Self.configuredJSON.replacingOccurrences(
				of: "\"lastStatus\": \"accepted\"", with: "\"lastStatus\": \"\(status)\"")
			let decoded = try JSONDecoder().decode(AgentWebhook.self, from: Data(json.utf8))
			#expect(decoded.lastStatus?.rawValue == status)
		}
	}

	@Test("Keeps the last rejection when the endpoint is toggled")
	func keepsTheLastRejection() throws {
		let json = Self.configuredJSON.replacingOccurrences(
			of: "\"lastStatus\": \"accepted\"",
			with: "\"lastStatus\": \"accepted\", \"lastRejectedAt\": \"2026-12-28T00:30:00.000Z\", \"lastRejectionReason\": \"member_left\"")
		let toggled = try JSONDecoder().decode(AgentWebhook.self, from: Data(json.utf8)).settingEnabled(false)
		#expect(toggled.lastRejectedAt == "2026-12-28T00:30:00.000Z")
		#expect(toggled.lastRejectionReason == .memberLeft)
	}

	@Test("Decodes and encodes the one-time create/rotate response")
	func decodesCreatedResponse() throws {
		let created = try JSONDecoder().decode(
			AgentWebhookCreated.self, from: Data(Self.createdJSON.utf8))
		#expect(created.secret == "whsec_once")
		#expect(created.configured)
		#expect(created.endpointId == "wh_1")
		#expect(created.url == "https://hare.test/hooks/agents/agent_1/wh_1")
		#expect(created.enabled)
		#expect(created.targetUserId == "user_1")
		#expect(created.lastReceivedAt == nil)
		#expect(created.lastStatus == nil)

		let endpoint = created.endpoint
		#expect(endpoint == AgentWebhook(
			configured: true,
			endpointId: "wh_1",
			url: "https://hare.test/hooks/agents/agent_1/wh_1",
			enabled: true,
			targetUserId: "user_1",
			createdAt: "2026-12-28T00:00:00.000Z",
			updatedAt: "2026-12-28T00:00:00.000Z"))
		#expect(created.webhook == endpoint)

		let payload = try JSONDecoder().decode(
			JSONValue.self, from: try JSONEncoder().encode(created))
		#expect(payload["secret"]?.string == "whsec_once")
		#expect(payload["endpointId"]?.string == "wh_1")
		#expect(payload["configured"]?.bool == true)
		#expect(payload["endpoint"] == nil)
	}

	@Test("Encodes PATCH/DELETE payloads and preserves fields when toggling optimistically")
	func encodesInputsAndTogglesEndpoint() throws {
		let patch = try JSONDecoder().decode(
			JSONValue.self, from: try JSONEncoder().encode(AgentWebhookEnabledInput(enabled: false)))
		#expect(patch == ["enabled": false])

		let delete = try JSONDecoder().decode(
			JSONValue.self, from: try JSONEncoder().encode(DeleteAgentWebhookResponse(deleted: true)))
		#expect(delete == ["deleted": true])

		let original = AgentWebhook(
			configured: true,
			endpointId: "wh_1",
			url: "https://hare.test/hooks/agents/agent_1/wh_1",
			enabled: true,
			targetUserId: "user_1",
			createdAt: "2026-12-28T00:00:00.000Z",
			updatedAt: "2026-12-28T00:00:00.000Z",
			lastReceivedAt: "2026-12-28T01:00:00.000Z",
			lastStatus: .rejected)
		let disabled = original.settingEnabled(false)
		#expect(original.enabled)
		#expect(!disabled.enabled)
		#expect(disabled.configured)
		#expect(disabled.endpointId == "wh_1")
		#expect(disabled.url == "https://hare.test/hooks/agents/agent_1/wh_1")
		#expect(disabled.targetUserId == "user_1")
		#expect(disabled.createdAt == "2026-12-28T00:00:00.000Z")
		#expect(disabled.updatedAt == "2026-12-28T00:00:00.000Z")
		#expect(disabled.lastReceivedAt == "2026-12-28T01:00:00.000Z")
		#expect(disabled.lastStatus == .rejected)
	}

	@Test("APIClient calls GET/POST/PATCH/DELETE .../webhook with the exact contract")
	func apiClientCRUDMatchesContract() async throws {
		let backend = FakeWebhookBackend()
		let (client, transport) = try makeWebhookClient { request in
			try await backend.handle(request)
		}

		let initial = try await client.getAgentWebhook(orgId: "org_1", agentId: "agent_1")
		#expect(initial == .unconfigured)

		let created = try await client.createOrRotateAgentWebhook(
			orgId: "org_1", agentId: "agent_1")
		#expect(created.configured)
		#expect(created.endpointId == "wh_1")
		#expect(created.url == "https://hare.test/hooks/agents/agent_1/wh_1")
		#expect(created.enabled)
		#expect(created.targetUserId == "user_1")
		#expect(created.secret == "whsec_test_1")

		let rotated = try await client.createOrRotateAgentWebhook(
			orgId: "org_1", agentId: "agent_1")
		#expect(rotated.endpointId == "wh_1")
		#expect(rotated.url == created.url)
		#expect(rotated.secret == "whsec_test_2")
		#expect(rotated.secret != created.secret)

		let listed = try await client.getAgentWebhook(orgId: "org_1", agentId: "agent_1")
		#expect(listed.configured)
		#expect(listed.endpointId == "wh_1")
		#expect(listed.enabled)
		#expect(listed.updatedAt == "2026-12-29T00:00:00.000Z")

		let disabled = try await client.setAgentWebhookEnabled(
			orgId: "org_1", agentId: "agent_1", enabled: false)
		#expect(!disabled.enabled)
		#expect(disabled.endpointId == "wh_1")

		let enabled = try await client.setAgentWebhookEnabled(
			orgId: "org_1", agentId: "agent_1", enabled: true)
		#expect(enabled.enabled)
		#expect(enabled.endpointId == "wh_1")

		let deleted = try await client.deleteAgentWebhook(orgId: "org_1", agentId: "agent_1")
		#expect(deleted.deleted)

		let deletedAgain = try await client.deleteAgentWebhook(orgId: "org_1", agentId: "agent_1")
		#expect(!deletedAgain.deleted)
		#expect(try await client.getAgentWebhook(orgId: "org_1", agentId: "agent_1") == .unconfigured)

		let recorded = await transport.requests
		#expect(recorded.map { "\($0.httpMethod ?? "") \($0.url!.path)" } == [
			"GET /api/v1/orgs/org_1/agents/agent_1/webhook",
			"POST /api/v1/orgs/org_1/agents/agent_1/webhook",
			"POST /api/v1/orgs/org_1/agents/agent_1/webhook",
			"GET /api/v1/orgs/org_1/agents/agent_1/webhook",
			"PATCH /api/v1/orgs/org_1/agents/agent_1/webhook",
			"PATCH /api/v1/orgs/org_1/agents/agent_1/webhook",
			"DELETE /api/v1/orgs/org_1/agents/agent_1/webhook",
			"DELETE /api/v1/orgs/org_1/agents/agent_1/webhook",
			"GET /api/v1/orgs/org_1/agents/agent_1/webhook",
		])
		for request in recorded {
			#expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer tok_webhook")
		}
		#expect(recorded[0].httpBody == nil)
		#expect(recorded[1].httpBody == nil)
		#expect(recorded[2].httpBody == nil)
		#expect(recorded[6].httpBody == nil)
		#expect(recorded[7].httpBody == nil)

		let firstPatch = try #require(recorded[4].httpBody)
		#expect(recorded[4].value(forHTTPHeaderField: "Content-Type") == "application/json")
		#expect(try JSONDecoder().decode(JSONValue.self, from: firstPatch) == ["enabled": false])
		let secondPatch = try #require(recorded[5].httpBody)
		#expect(recorded[5].value(forHTTPHeaderField: "Content-Type") == "application/json")
		#expect(try JSONDecoder().decode(JSONValue.self, from: secondPatch) == ["enabled": true])
	}

	@Test("APIClient surfaces Hares webhook errors")
	func apiClientSurfacesWebhookErrors() async throws {
		let (client, _) = try makeWebhookClient { request in
			switch request.httpMethod {
			case "POST":
				return (403, #"{"error":"FORBIDDEN","message":"Only owners and admins can manage webhooks."}"#)
			case "PATCH":
				return (
					400,
					#"{"error":"BAD_REQUEST","message":"Inbound webhooks require WEBHOOK_KEK."}"#
				)
			default:
				return (404, #"{"error":"NOT_FOUND","message":"Agent not found."}"#)
			}
		}

		await #expect(
			throws: APIError.server(
				status: 403, error: "FORBIDDEN",
				message: "Only owners and admins can manage webhooks.")
		) {
			try await client.createOrRotateAgentWebhook(orgId: "org_1", agentId: "agent_1")
		}
		await #expect(
			throws: APIError.server(
				status: 400, error: "BAD_REQUEST",
				message: "Inbound webhooks require WEBHOOK_KEK.")
		) {
			try await client.setAgentWebhookEnabled(
				orgId: "org_1", agentId: "agent_1", enabled: true)
		}
		await #expect(
			throws: APIError.server(status: 404, error: "NOT_FOUND", message: "Agent not found.")
		) {
			try await client.getAgentWebhook(orgId: "org_1", agentId: "missing")
		}
		await #expect(
			throws: APIError.server(status: 404, error: "NOT_FOUND", message: "Agent not found.")
		) {
			try await client.deleteAgentWebhook(orgId: "org_1", agentId: "missing")
		}
	}

	@Test("StubHareClient round-trips webhook lifecycle")
	func stubClientRoundTripsWebhookLifecycle() async throws {
		let stub = StubHareClient(signedIn: true)
		let unconfigured = try await stub.getAgentWebhook(
			orgId: "org_personal", agentId: "agent_notes")
		#expect(unconfigured == .unconfigured)

		let existing = try await stub.getAgentWebhook(
			orgId: "org_personal", agentId: "agent_assistant")
		#expect(existing.configured)
		#expect(existing.endpointId == "wh_stub_1")
		#expect(existing.url == "https://hare.example/hooks/agents/agent_assistant/wh_stub_1")
		#expect(existing.enabled)

		let rotated = try await stub.createOrRotateAgentWebhook(
			orgId: "org_personal", agentId: "agent_assistant")
		#expect(rotated.endpointId == existing.endpointId)
		#expect(rotated.url == existing.url)
		#expect(rotated.secret.hasPrefix("whsec_stub_"))

		let disabled = try await stub.setAgentWebhookEnabled(
			orgId: "org_personal", agentId: "agent_assistant", enabled: false)
		#expect(!disabled.enabled)
		#expect(disabled.endpointId == existing.endpointId)

		let enabled = try await stub.setAgentWebhookEnabled(
			orgId: "org_personal", agentId: "agent_assistant", enabled: true)
		#expect(enabled.enabled)

		let deleted = try await stub.deleteAgentWebhook(
			orgId: "org_personal", agentId: "agent_assistant")
		#expect(deleted.deleted)
		#expect(try await stub.getAgentWebhook(orgId: "org_personal", agentId: "agent_assistant") == .unconfigured)
		let deletedAgain = try await stub.deleteAgentWebhook(
			orgId: "org_personal", agentId: "agent_assistant")
		#expect(!deletedAgain.deleted)

		let created = try await stub.createOrRotateAgentWebhook(
			orgId: "org_personal", agentId: "agent_notes")
		#expect(created.configured)
		#expect(created.endpointId == "wh_stub_2")
		#expect(created.url == "https://hare.example/hooks/agents/agent_notes/wh_stub_2")
		#expect(created.enabled)
		#expect(created.secret.hasPrefix("whsec_stub_"))

		await #expect(
			throws: APIError.server(
				status: 404, error: "NOT_FOUND", message: "Webhook endpoint not found.")
		) {
			try await stub.setAgentWebhookEnabled(
				orgId: "org_personal", agentId: "agent_support", enabled: false)
		}
	}

	@Test func unconfiguredWebhookHasNilOptionalFields() {
		let webhook = AgentWebhook.unconfigured
		#expect(!webhook.configured)
		#expect(webhook.endpointId == nil)
		#expect(webhook.url == nil)
		#expect(!webhook.enabled)
		#expect(webhook.targetUserId == nil)
		#expect(webhook.lastReceivedAt == nil)
		#expect(webhook.lastStatus == nil)
	}
}
