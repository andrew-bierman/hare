import Foundation
import Testing

@testable import HareKit

private actor AgentSkillsTransport: HTTPTransport {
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

private let skillsBase = URL(string: "https://hare.test")!

private func makeSkillsClient(
	_ handler: @escaping AgentSkillsTransport.Handler
) throws -> (APIClient, AgentSkillsTransport) {
	let store = InMemoryTokenStore()
	try store.save(TokenSet(accessToken: "tok_skills", refreshToken: nil, expiresAt: .distantFuture))
	let transport = AgentSkillsTransport(handler)
	let client = APIClient(baseURL: skillsBase, store: store, transport: transport)
	return (client, transport)
}

private let activeSkillJSON = """
	{
		"id": "skill_1",
		"agentId": "agent_1",
		"slug": "weekly-status",
		"command": "/weekly-status",
		"title": "Weekly Status",
		"description": "Draft a concise weekly status update.",
		"body": "1. Summarize shipped work\\n2. List blockers",
		"status": "active",
		"authoredBy": "user",
		"lastUsedAt": null,
		"archivedAt": null,
		"createdAt": "2026-12-28T00:00:00.000Z",
		"updatedAt": "2026-12-28T00:00:00.000Z"
	}
	"""

private let archivedSkillJSON = """
	{
		"id": "skill_2",
		"agentId": "agent_1",
		"slug": "release-notes",
		"command": "/release-notes",
		"title": "Release Notes",
		"description": "Turn merged changes into release notes.",
		"body": "Group changes into highlights and fixes.",
		"status": "archived",
		"authoredBy": "agent",
		"lastUsedAt": "2026-12-27T10:00:00.000Z",
		"archivedAt": "2026-12-27T12:00:00.000Z",
		"createdAt": "2026-12-20T00:00:00.000Z",
		"updatedAt": "2026-12-27T12:00:00.000Z"
	}
	"""

/// Request body decoded by the fake skills backend.
private struct SkillRequestBody: Decodable {
	let title: String
	let description: String
	let body: String
}

/// In-memory server for the skills endpoints so the tests exercise the full create/update/archive/re-activate flow.
private actor FakeSkillBackend {
	private var skills: [String: AgentSkill] = [:]
	private var nextID = 1

	func handle(_ request: URLRequest) throws -> (Int, String) {
		let path = request.url?.path ?? ""
		let method = request.httpMethod ?? "GET"
		if method == "GET", path.hasSuffix("/skills") {
			let active = skills.values.filter { $0.status == .active }.sorted { $0.slug < $1.slug }
			let encoded = try Self.encode(AgentSkillsResponse(skills: active))
			return (200, encoded)
		}
		guard let slug = path.split(separator: "/").last.map(String.init), path.contains("/skills/") else {
			return (404, #"{"error":"NOT_FOUND","message":"Not found."}"#)
		}
		switch method {
		case "PUT":
			guard let data = request.httpBody else {
				return (400, #"{"error":"BAD_REQUEST","message":"Missing body."}"#)
			}
			let body = try JSONDecoder().decode(SkillRequestBody.self, from: data)
			let existing = skills[slug]
			let timestamp = "2026-12-28T00:00:00.000Z"
			let skill = AgentSkill(
				id: existing?.id ?? "skill_\(nextID)",
				agentId: existing?.agentId ?? "agent_1",
				slug: slug,
				title: body.title,
				description: body.description,
				body: body.body,
				status: .active,
				authoredBy: .user,
				lastUsedAt: existing?.lastUsedAt,
				archivedAt: nil,
				createdAt: existing?.createdAt ?? timestamp,
				updatedAt: timestamp)
			if existing == nil { nextID += 1 }
			skills[slug] = skill
			let response = SaveAgentSkillResponse(
				skill: skill, created: existing == nil, reactivated: existing?.status == .archived)
			let encoded = try Self.encode(response)
			return (200, encoded)
		case "DELETE":
			guard let existing = skills[slug] else {
				let encoded = try Self.encode(DeleteAgentSkillResponse(archived: false, slug: slug))
				return (200, encoded)
			}
			let archived = AgentSkill(
				id: existing.id, agentId: existing.agentId, slug: existing.slug, command: existing.command,
				title: existing.title, description: existing.description, body: existing.body,
				status: .archived, authoredBy: existing.authoredBy, lastUsedAt: existing.lastUsedAt,
				archivedAt: "2026-12-28T00:00:00.000Z", createdAt: existing.createdAt,
				updatedAt: "2026-12-28T00:00:00.000Z")
			skills[slug] = archived
			let encoded = try Self.encode(DeleteAgentSkillResponse(archived: true, slug: slug))
			return (200, encoded)
		default:
			return (405, #"{"error":"METHOD_NOT_ALLOWED","message":"Method not allowed."}"#)
		}
	}

	private static func encode<T: Encodable>(_ value: T) throws -> String {
		let data = try JSONEncoder().encode(value)
		return String(decoding: data, as: UTF8.self)
	}
}

struct AgentSkillsTests {
	// MARK: - DTOs

	@Test func decodesActiveAndArchivedAgentSkills() throws {
		let active = try JSONDecoder().decode(AgentSkill.self, from: Data(activeSkillJSON.utf8))
		#expect(active.id == "skill_1")
		#expect(active.agentId == "agent_1")
		#expect(active.slug == "weekly-status")
		#expect(active.command == "/weekly-status")
		#expect(active.title == "Weekly Status")
		#expect(active.description == "Draft a concise weekly status update.")
		#expect(active.body.contains("1. Summarize shipped work"))
		#expect(active.status == .active)
		#expect(active.authoredBy == .user)
		#expect(active.lastUsedAt == nil)
		#expect(active.archivedAt == nil)
		#expect(active.createdAt == "2026-12-28T00:00:00.000Z")
		#expect(active.updatedAt == "2026-12-28T00:00:00.000Z")

		let archived = try JSONDecoder().decode(AgentSkill.self, from: Data(archivedSkillJSON.utf8))
		#expect(archived.status == .archived)
		#expect(archived.authoredBy == .agent)
		#expect(archived.lastUsedAt == "2026-12-27T10:00:00.000Z")
		#expect(archived.archivedAt == "2026-12-27T12:00:00.000Z")
		#expect(archived.command == "/release-notes")
	}

	@Test func agentSkillInputEncodesTitleDescriptionAndBodyOnly() throws {
		let input = AgentSkillInput(title: "Weekly Status", description: "Draft it.", body: "1. Do it")
		let encoded = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(input))
		#expect(encoded == [
			"title": "Weekly Status",
			"description": "Draft it.",
			"body": "1. Do it",
		])
	}

	@Test func skillResponseEnvelopesDecode() throws {
		let list = try JSONDecoder().decode(
			AgentSkillsResponse.self,
			from: Data(#"{"skills":[\#(activeSkillJSON)]}"#.utf8))
		#expect(list.skills.map(\.slug) == ["weekly-status"])

		let saved = try JSONDecoder().decode(
			SaveAgentSkillResponse.self,
			from: Data(#"{"skill":\#(activeSkillJSON),"created":true,"reactivated":false}"#.utf8))
		#expect(saved.created)
		#expect(!saved.reactivated)
		#expect(saved.skill.command == "/weekly-status")

		let deleted = try JSONDecoder().decode(
			DeleteAgentSkillResponse.self, from: Data(#"{"archived":true,"slug":"weekly-status"}"#.utf8))
		#expect(deleted.archived)
		#expect(deleted.slug == "weekly-status")
	}

	// MARK: - APIClient CRUD

	@Test func agentSkillCRUDRoundTripsThroughTheEndpoints() async throws {
		let backend = FakeSkillBackend()
		let (client, transport) = try makeSkillsClient { request in
			try await backend.handle(request)
		}

		#expect(try await client.listAgentSkills(orgId: "org_1", agentId: "agent_1").isEmpty)

		let input = AgentSkillInput(
			title: "Weekly Status", description: "Draft a concise weekly status update.",
			body: "1. Summarize shipped work")
		let saved = try await client.saveAgentSkill(
			orgId: "org_1", agentId: "agent_1", slug: "weekly-status", input: input)
		#expect(saved.created)
		#expect(!saved.reactivated)
		#expect(saved.skill.slug == "weekly-status")
		#expect(saved.skill.command == "/weekly-status")
		#expect(saved.skill.title == "Weekly Status")

		let listed = try await client.listAgentSkills(orgId: "org_1", agentId: "agent_1")
		#expect(listed.map(\.slug) == ["weekly-status"])
		#expect(listed.first?.body == "1. Summarize shipped work")

		let updatedInput = AgentSkillInput(
			title: "Weekly Update", description: "Draft a concise weekly status update.",
			body: "1. Summarize shipped work")
		let updated = try await client.saveAgentSkill(
			orgId: "org_1", agentId: "agent_1", slug: "weekly-status", input: updatedInput)
		#expect(!updated.created)
		#expect(!updated.reactivated)
		#expect(updated.skill.title == "Weekly Update")

		let deleted = try await client.deleteAgentSkill(
			orgId: "org_1", agentId: "agent_1", slug: "weekly-status")
		#expect(deleted.archived)
		#expect(deleted.slug == "weekly-status")
		#expect(try await client.listAgentSkills(orgId: "org_1", agentId: "agent_1").isEmpty)

		let restored = try await client.saveAgentSkill(
			orgId: "org_1", agentId: "agent_1", slug: "weekly-status", input: input)
		#expect(!restored.created)
		#expect(restored.reactivated)
		let restoredSlugs = try await client.listAgentSkills(orgId: "org_1", agentId: "agent_1").map(\.slug)
		#expect(restoredSlugs == ["weekly-status"])

		let requests = await transport.requests
		#expect(requests.map { "\($0.httpMethod ?? "") \($0.url!.path)" } == [
			"GET /api/v1/orgs/org_1/agents/agent_1/skills",
			"PUT /api/v1/orgs/org_1/agents/agent_1/skills/weekly-status",
			"GET /api/v1/orgs/org_1/agents/agent_1/skills",
			"PUT /api/v1/orgs/org_1/agents/agent_1/skills/weekly-status",
			"DELETE /api/v1/orgs/org_1/agents/agent_1/skills/weekly-status",
			"GET /api/v1/orgs/org_1/agents/agent_1/skills",
			"PUT /api/v1/orgs/org_1/agents/agent_1/skills/weekly-status",
			"GET /api/v1/orgs/org_1/agents/agent_1/skills",
		])
		for request in requests {
			#expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer tok_skills")
		}
		let put = try #require(requests.first { $0.httpMethod == "PUT" })
		#expect(put.value(forHTTPHeaderField: "Content-Type") == "application/json")
		let putData = try #require(put.httpBody)
		let putBody = try JSONDecoder().decode(JSONValue.self, from: putData)
		#expect(putBody == [
			"title": "Weekly Status",
			"description": "Draft a concise weekly status update.",
			"body": "1. Summarize shipped work",
		])
		let delete = try #require(requests.first { $0.httpMethod == "DELETE" })
		#expect(delete.httpBody == nil)
	}

	@Test func skillErrorsSurfaceHaresMessage() async throws {
		let (client, _) = try makeSkillsClient { request in
			if request.httpMethod == "PUT" {
				return (
					400,
					#"{"error":"BAD_REQUEST","message":"Skill title must be between 1 and 80 characters."}"#
				)
			}
			return (404, #"{"error":"NOT_FOUND","message":"Agent not found."}"#)
		}
		await #expect(
			throws: APIError.server(
				status: 400, error: "BAD_REQUEST",
				message: "Skill title must be between 1 and 80 characters.")
		) {
			try await client.saveAgentSkill(
				orgId: "org_1", agentId: "agent_1", slug: "weekly-status",
				input: AgentSkillInput(title: "", description: "D", body: "B"))
		}
		await #expect(
			throws: APIError.server(status: 404, error: "NOT_FOUND", message: "Agent not found.")
		) {
			try await client.listAgentSkills(orgId: "org_1", agentId: "missing")
		}
	}

	// MARK: - StubHareClient

	@Test func stubClientRoundTripsSkillsCRUD() async throws {
		let client = StubHareClient(signedIn: true)
		let initial = try await client.listAgentSkills(orgId: "org_personal", agentId: "agent_assistant")
		#expect(initial.map(\.slug).sorted() == ["release-notes", "weekly-status"])
		#expect(try await client.listAgentSkills(orgId: "org_personal", agentId: "agent_notes").isEmpty)

		let input = AgentSkillInput(title: "Triage Bug", description: "Triage an incoming bug.", body: "1. Reproduce")
		let saved = try await client.saveAgentSkill(
			orgId: "org_personal", agentId: "agent_assistant", slug: " /Triage Bug! ", input: input)
		#expect(saved.created)
		#expect(!saved.reactivated)
		#expect(saved.skill.slug == "triage-bug")
		#expect(saved.skill.command == "/triage-bug")
		#expect(saved.skill.title == "Triage Bug")

		let updated = try await client.saveAgentSkill(
			orgId: "org_personal", agentId: "agent_assistant", slug: "triage-bug",
			input: AgentSkillInput(title: "Triage Bugs", description: "Triage bugs.", body: "1. Reproduce"))
		#expect(!updated.created)
		#expect(!updated.reactivated)
		#expect(updated.skill.title == "Triage Bugs")
		let afterUpdate = try await client.listAgentSkills(orgId: "org_personal", agentId: "agent_assistant")
		#expect(afterUpdate.contains { $0.slug == "triage-bug" && $0.title == "Triage Bugs" })

		let deleted = try await client.deleteAgentSkill(
			orgId: "org_personal", agentId: "agent_assistant", slug: "triage-bug")
		#expect(deleted.archived)
		#expect(deleted.slug == "triage-bug")
		let afterDelete = try await client.listAgentSkills(orgId: "org_personal", agentId: "agent_assistant")
		#expect(!afterDelete.contains { $0.slug == "triage-bug" })

		let restored = try await client.saveAgentSkill(
			orgId: "org_personal", agentId: "agent_assistant", slug: "triage-bug", input: input)
		#expect(!restored.created)
		#expect(restored.reactivated)
		#expect(restored.skill.status == .active)

		let missing = try await client.deleteAgentSkill(
			orgId: "org_personal", agentId: "agent_assistant", slug: "does-not-exist")
		#expect(!missing.archived)
		#expect(missing.slug == "does-not-exist")
	}

	@Test func slugNormalizationHandlesLeadingSlashesAndWhitespace() async throws {
		let client = StubHareClient(signedIn: true)
		let saved = try await client.saveAgentSkill(
			orgId: "org_personal",
			agentId: "agent_assistant",
			slug: "  ///Daily Standup--2026  ",
			input: AgentSkillInput(title: "Daily Standup", description: "Standup summary.", body: "1. Updates")
		)
		#expect(saved.skill.slug == "daily-standup-2026")
		#expect(saved.skill.command == "/daily-standup-2026")
	}
}
