import Foundation
import Testing

@testable import HareKit

private actor AgentLifecycleTransport: HTTPTransport {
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

private let lifecycleBase = URL(string: "https://hare.test")!

private func makeLifecycleClient(
	_ handler: @escaping AgentLifecycleTransport.Handler
) throws -> (APIClient, AgentLifecycleTransport) {
	let store = InMemoryTokenStore()
	try store.save(TokenSet(accessToken: "tok_lifecycle", refreshToken: nil, expiresAt: .distantFuture))
	let transport = AgentLifecycleTransport(handler)
	let client = APIClient(baseURL: lifecycleBase, store: store, transport: transport)
	return (client, transport)
}

private let optionsJSON = """
	{
		"templates": [
			{
				"id": "assistant",
				"title": "Assistant",
				"description": "A helpful general-purpose assistant.",
				"category": "General",
				"modelId": "@cf/moonshotai/kimi-k2.6"
			},
			{
				"id": "coder",
				"title": "Coder",
				"description": "Writes and reviews code.",
				"category": "Engineering",
				"modelId": null
			}
		],
		"models": [
			{
				"id": "@cf/moonshotai/kimi-k2.6",
				"label": "kimi-k2.6",
				"price": { "input": 600000, "output": 2500000, "cachedInput": 150000 },
				"contextWindow": 256000
			},
			{
				"id": "@cf/zai-org/glm-4.7-flash",
				"label": "glm-4.7-flash",
				"price": { "input": 100000, "output": 300000 },
				"contextWindow": null
			}
		],
		"byokModels": [
			{
				"id": "openai/gpt-4o",
				"label": "GPT-4o",
				"provider": "openai",
				"hasKey": true,
				"speakers": ["alloy", "nova"]
			}
		]
	}
	"""

struct AgentLifecycleAPITests {
	// MARK: - DTOs

	@Test func agentOptionsDecodesTemplatesModelsAndByokModels() throws {
		let options = try JSONDecoder().decode(AgentOptions.self, from: Data(optionsJSON.utf8))
		#expect(options.templates.count == 2)
		#expect(options.templates[0].id == "assistant")
		#expect(options.templates[0].category == "General")
		#expect(options.templates[0].modelId == "@cf/moonshotai/kimi-k2.6")
		#expect(options.templates[1].modelId == nil)

		#expect(options.models.count == 2)
		#expect(options.models[0].label == "kimi-k2.6")
		#expect(options.models[0].price.input == 600_000)
		#expect(options.models[0].price.output == 2_500_000)
		#expect(options.models[0].price.cachedInput == 150_000)
		#expect(options.models[0].contextWindow == 256_000)
		#expect(options.models[1].price.cachedInput == nil)
		#expect(options.models[1].contextWindow == nil)

		#expect(options.byokModels.count == 1)
		#expect(options.byokModels[0].id == "openai/gpt-4o")
		#expect(options.byokModels[0].provider == "openai")
		#expect(options.byokModels[0].hasKey)
		#expect(options.byokModels[0].speakers == ["alloy", "nova"])

		let roundTripped = try JSONDecoder().decode(
			AgentOptions.self, from: JSONEncoder().encode(options))
		#expect(roundTripped == options)
	}

	@Test func createAgentRequestEncodesOnlyBackendFieldsAndOmitsNilTimezone() throws {
		let request = CreateAgentRequest(templateId: "assistant", name: "Ops", modelId: "@cf/x")
		let encoded = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(request))
		#expect(encoded == [
			"templateId": "assistant",
			"name": "Ops",
			"modelId": "@cf/x",
		])
		#expect(encoded["timezone"] == nil)

		let withZone = CreateAgentRequest(
			templateId: "assistant", name: "Ops", modelId: "@cf/x", timezone: "America/New_York")
		let zoned = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(withZone))
		#expect(zoned["timezone"] == .string("America/New_York"))
	}

	@Test func createAgentAndPausedResponsesDecode() throws {
		let created = try JSONDecoder().decode(
			CreateAgentResponse.self, from: Data(#"{"id":"agent_new"}"#.utf8))
		#expect(created.id == "agent_new")

		let paused = try JSONDecoder().decode(SetAgentPausedResponse.self, from: Data(#"{"paused":true}"#.utf8))
		#expect(paused.paused)
		let resumed = try JSONDecoder().decode(SetAgentPausedResponse.self, from: Data(#"{"paused":false}"#.utf8))
		#expect(!resumed.paused)
	}

	// MARK: - APIClient requests

	@Test func agentOptionsUsesGETWithBearerToken() async throws {
		let (client, transport) = try makeLifecycleClient { request in
			#expect(request.httpMethod == "GET")
			#expect(request.url?.absoluteString == "https://hare.test/api/v1/orgs/org_1/agents/options")
			#expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer tok_lifecycle")
			#expect(request.value(forHTTPHeaderField: "Accept") == "application/json")
			return (200, optionsJSON)
		}

		let options = try await client.agentOptions(orgId: "org_1")
		#expect(options.templates.map(\.id) == ["assistant", "coder"])
		#expect(options.models.map(\.id) == ["@cf/moonshotai/kimi-k2.6", "@cf/zai-org/glm-4.7-flash"])
		#expect(options.byokModels.first?.label == "GPT-4o")
		#expect(await transport.requests.count == 1)
	}

	@Test func createAgentPostsTemplateNameAndModel() async throws {
		let (client, transport) = try makeLifecycleClient { request in
			#expect(request.httpMethod == "POST")
			#expect(request.url?.absoluteString == "https://hare.test/api/v1/orgs/org_1/agents")
			#expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer tok_lifecycle")
			#expect(request.value(forHTTPHeaderField: "Content-Type") == "application/json")
			let data = try #require(request.httpBody)
			let body = try JSONDecoder().decode(JSONValue.self, from: data)
			#expect(body == [
				"templateId": "assistant",
				"name": "Ops",
				"modelId": "@cf/moonshotai/kimi-k2.6",
			])
			return (200, #"{"id":"agent_new"}"#)
		}

		let created = try await client.createAgent(
			orgId: "org_1", templateId: "assistant", name: "Ops",
			modelId: "@cf/moonshotai/kimi-k2.6")
		#expect(created.id == "agent_new")
		#expect(await transport.requests.count == 1)
	}

	@Test func setAgentPausedRoundTripsTrueAndFalse() async throws {
		let (client, transport) = try makeLifecycleClient { request in
			#expect(request.httpMethod == "PUT")
			#expect(request.url?.absoluteString == "https://hare.test/api/v1/orgs/org_1/agents/agent_1/paused")
			#expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer tok_lifecycle")
			#expect(request.value(forHTTPHeaderField: "Content-Type") == "application/json")
			let data = try #require(request.httpBody)
			let body = try JSONDecoder().decode(JSONValue.self, from: data)
			let paused = body["paused"]?.bool ?? false
			#expect(body == ["paused": .bool(paused)])
			return (200, paused ? #"{"paused":true}"# : #"{"paused":false}"#)
		}

		let paused = try await client.setAgentPaused(orgId: "org_1", agentId: "agent_1", paused: true)
		#expect(paused.paused)
		let resumed = try await client.setAgentPaused(orgId: "org_1", agentId: "agent_1", paused: false)
		#expect(!resumed.paused)

		let requests = await transport.requests
		#expect(requests.count == 2)
		for request in requests {
			let data = try #require(request.httpBody)
			let body = try JSONDecoder().decode(JSONValue.self, from: data)
			#expect((body.object?.keys.sorted() ?? []) == ["paused"])
		}
		let bodies = try requests.map { request in
			let data = try #require(request.httpBody)
			return try JSONDecoder().decode(JSONValue.self, from: data)
		}
		#expect(bodies == [["paused": true], ["paused": false]])
	}

	@Test func deleteAgentRoundTrips() async throws {
		let (client, transport) = try makeLifecycleClient { request in
			#expect(request.httpMethod == "DELETE")
			#expect(request.url?.absoluteString == "https://hare.test/api/v1/orgs/org_1/agents/agent_1")
			return (200, #"{"deleted":true,"id":"agent_1"}"#)
		}
		let deleted = try await client.deleteAgent(orgId: "org_1", agentId: "agent_1")
		#expect(deleted.deleted)
		#expect(deleted.id == "agent_1")
		#expect(await transport.requests.count == 1)
	}

	@Test func archivingPutsTheFlagAndListsArchivedAgents() async throws {
		let (client, transport) = try makeLifecycleClient { request in
			request.httpMethod == "PUT" ? (200, #"{"archived":true}"#) : (200, #"{"role":"owner","agents":[]}"#)
		}
		let response = try await client.setAgentArchived(orgId: "org_1", agentId: "agent_1", archived: true)
		#expect(response.archived)
		#expect(try await client.archivedAgents(orgId: "org_1").isEmpty)
		let paths = await transport.requests.map { $0.url?.path }
		#expect(paths == ["/api/v1/orgs/org_1/agents/agent_1/archived", "/api/v1/orgs/org_1/agents/archived"])
	}

	@Test func theStubMovesAnArchivedAgentBetweenTheLists() async throws {
		let client = StubHareClient()
		let agent = try #require(try await client.agents(orgId: "org_personal").first)
		_ = try await client.setAgentArchived(orgId: "org_personal", agentId: agent.id, archived: true)
		#expect(try await client.agents(orgId: "org_personal").allSatisfy { $0.id != agent.id })
		#expect(try await client.archivedAgents(orgId: "org_personal").map(\.id) == [agent.id])
		_ = try await client.setAgentArchived(orgId: "org_personal", agentId: agent.id, archived: false)
		#expect(try await client.agents(orgId: "org_personal").contains { $0.id == agent.id })
	}

	@Test func lifecycleErrorsSurfaceHaresMessage() async throws {
		let (client, _) = try makeLifecycleClient { _ in
			(403, #"{"error":"FORBIDDEN","message":"Only owners and admins can create agents."}"#)
		}
		await #expect(
			throws: APIError.server(
				status: 403, error: "FORBIDDEN", message: "Only owners and admins can create agents.")
		) {
			try await client.createAgent(
				orgId: "org_1", templateId: "assistant", name: "Ops", modelId: "@cf/x")
		}
	}

	// MARK: - StubHareClient

	@Test func stubClientRoundTripsCreateAndPause() async throws {
		let client = StubHareClient(signedIn: true)
		let options = try await client.agentOptions(orgId: "org_personal")
		#expect(options.templates.map(\.id) == ["assistant", "coder"])
		#expect(!options.models.isEmpty)

		let created = try await client.createAgent(
			orgId: "org_personal", templateId: "assistant", name: "Ops",
			modelId: "@cf/moonshotai/kimi-k2.6")
		let afterCreate = try await client.agents(orgId: "org_personal")
		#expect(afterCreate.first?.id == created.id)
		#expect(afterCreate.first?.name == "Ops")
		#expect(afterCreate.first?.status == .active)

		let paused = try await client.setAgentPaused(orgId: "org_personal", agentId: created.id, paused: true)
		#expect(paused.paused)
		let afterPause = try await client.agents(orgId: "org_personal")
		#expect(afterPause.first?.id == created.id)
		#expect(afterPause.first?.status == .suspended)

		let resumed = try await client.setAgentPaused(orgId: "org_personal", agentId: created.id, paused: false)
		#expect(!resumed.paused)
		let afterResume = try await client.agents(orgId: "org_personal")
		#expect(afterResume.first?.status == .active)
		#expect(afterResume.count == (StubHareClient.sampleAgents["org_personal"]?.count ?? 0) + 1)

		let deleted = try await client.deleteAgent(orgId: "org_personal", agentId: created.id)
		#expect(deleted.deleted)
		#expect(deleted.id == created.id)
		let afterDelete = try await client.agents(orgId: "org_personal")
		#expect(!afterDelete.contains { $0.id == created.id })
	}
}
