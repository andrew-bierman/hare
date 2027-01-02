import Foundation
import Testing

@testable import HareKit

/// Checks the HareKit types against the published contract, `packages/definition/schema/api-v1.schema.json`
/// (generated from `apiV1*` in @hare/definition). Both directions: an instance built from the schema decodes,
/// and what the type encodes has exactly the schema's properties with the right JSON types.
struct ContractTests {
	static let repoRoot = URL(fileURLWithPath: #filePath)
		.deletingLastPathComponent()  // HareKitTests
		.deletingLastPathComponent()  // Tests
		.deletingLastPathComponent()  // HareKit
		.deletingLastPathComponent()  // hare-apple
		.deletingLastPathComponent()  // apps
		.deletingLastPathComponent()

	static func schema(_ name: String) throws -> [String: Any] {
		let data = try Data(contentsOf: repoRoot.appending(path: "packages/definition/schema/\(name)"))
		return try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
	}

	static func response(_ key: String) throws -> [String: Any] {
		let properties = try #require(try schema("api-v1.schema.json")["properties"] as? [String: Any])
		return try #require(properties[key] as? [String: Any], "no \(key) in api-v1.schema.json")
	}

	static func check<T: Codable>(_ type: T.Type, _ key: String, sample: T) throws {
		let node = try response(key)
		// Schema → Swift: an instance with every nullable field null, and one with every field set.
		for nulls in [true, false] {
			let instance = try JSONSerialization.data(withJSONObject: SchemaInstance.build(node, nulls: nulls))
			#expect(throws: Never.self, "\(key) (nulls: \(nulls))") { try JSONDecoder().decode(T.self, from: instance) }
		}
		// Swift → schema.
		let encoded = try JSONSerialization.jsonObject(with: JSONEncoder().encode(sample))
		let problems = SchemaInstance.mismatches(encoded, node, path: key)
		#expect(problems.isEmpty, "\(problems)")
	}

	@Test func meMatchesTheSchema() throws {
		try Self.check(Me.self, "me", sample: Me(
			user: .init(id: "u", name: "n", email: "e", image: "i"),
			orgs: [Org(id: "o", name: "n", slug: "s", role: .admin)]
		))
	}

	@Test func agentsMatchTheSchema() throws {
		try Self.check(AgentsResponse.self, "agents", sample: AgentsResponse(
			role: .member,
			agents: [Agent(id: "a", name: "n", templateId: "t", status: .suspended, modelId: "m")]
		))
	}

	@Test func connectTokenMatchesTheSchema() throws {
		try Self.check(ConnectToken.self, "connectToken", sample: ConnectToken(token: "t", agent: "hare-chat", name: "a.u"))
	}

	@Test func catalogMatchesTheSchema() throws {
		try Self.check(CatalogResponse.self, "catalog", sample: CatalogResponse(kind: .tts, models: [
			CatalogModel(
				id: "m", label: "l", price: ["per 1k characters": 15000], contextWindow: 8000, efforts: ["low"],
				voices: ["asteria"], deprecationDate: "2027-01-01"),
		]))
	}

	@Test func agentDefinitionMatchesTheSchema() throws {
		// The definition is kept as JSON; a schema-built one must round-trip through the Swift type unchanged.
		let node = try #require((try Self.response("agentDefinition")["properties"] as? [String: Any])?["definition"] as? [String: Any])
		let definition = try JSONDecoder().decode(
			JSONValue.self, from: JSONSerialization.data(withJSONObject: SchemaInstance.build(node, nulls: false)))
		try Self.check(AgentDefinitionResponse.self, "agentDefinition", sample: AgentDefinitionResponse(
			agent: .init(id: "a", name: "n", version: nil), canEdit: false, definition: definition,
			sent: .init(model: "low", fallback: "provider-default")
		))
	}

	@Test func saveVersionMatchesTheSchema() throws {
		try Self.check(SaveVersionResponse.self, "saveVersion", sample: SaveVersionResponse(versionId: "v", versionNumber: 2))
	}

	@Test func activityMatchesTheSchema() throws {
		let run = ActivityRun(
			id: "r", agentId: "a", agentName: "n", trigger: .subAgent, status: .interrupted, model: "m",
			startedAt: 1, endedAt: 2, durationMs: 1, tokens: 3, toolCalls: 1, toolFailures: 1)
		try Self.check(Activity.self, "activity", sample: Activity(
			live: [run], recent: [run],
			totals: .init(runs: 1, completed: 1, medianDurationMs: 1),
			topAgents: [.init(agentId: "a", agentName: "n", runs: 1, failed: 0, tokens: 3, lastRunAt: 1)],
			tools: [.init(tool: "t", server: "s", calls: 1, failures: 0)],
			triggers: [
				.init(
					agentId: "a", agentName: "n", kind: .webhook, runs: 1, failed: 0, lastRunAt: 1, enabled: true,
					lastDelivery: .duplicate, lastRejectedAt: 1, lastRejectionReason: .signatureMismatch),
			],
			daily: [.init(date: "2026-12-25", runs: 1, failed: 0, tokens: 3)]
		))
	}

	/// Unknown values decode, so a new one in the contract would only show up here. `==` compares raw values,
	/// which are equal either way, so this matches the case itself.
	@Test func activityEnumsCoverTheSchema() throws {
		func values(_ list: String, _ field: String) throws -> [String] {
			let lists = try #require(try Self.response("activity")["properties"] as? [String: Any])
			let items = try #require((lists[list] as? [String: Any])?["items"] as? [String: Any])
			let node = try #require((items["properties"] as? [String: Any])?[field] as? [String: Any])
			return try #require(SchemaInstance.branch(node, for: "string")["enum"] as? [String])
		}
		for value in try values("recent", "trigger") + values("triggers", "kind") {
			if case .unknown = RunTrigger(rawValue: value) { Issue.record("trigger \(value)") }
			#expect(RunTrigger(rawValue: value).rawValue == value)
		}
		for value in try values("recent", "status") {
			if case .unknown = RunStatus(rawValue: value) { Issue.record("status \(value)") }
			#expect(RunStatus(rawValue: value).rawValue == value)
		}
		for value in try values("triggers", "lastDelivery") {
			if case .unknown = WebhookDelivery(rawValue: value) { Issue.record("delivery \(value)") }
			#expect(WebhookDelivery(rawValue: value).rawValue == value)
		}
		for value in try values("triggers", "lastRejectionReason") {
			if case .unknown = WebhookRejection(rawValue: value) { Issue.record("rejection \(value)") }
			#expect(WebhookRejection(rawValue: value).rawValue == value)
		}
	}

	@Test func catalogKindsCoverTheSchema() throws {
		let kinds = try #require(((try Self.response("catalog")["properties"] as? [String: Any])?["kind"] as? [String: Any])?["enum"] as? [String])
		#expect(Set(kinds) == Set(CatalogKind.allCases.map(\.rawValue)))
	}

	@Test func errorMatchesTheSchema() throws {
		try Self.check(APIErrorBody.self, "error", sample: APIErrorBody(error: "E", message: "m"))
	}

	@Test func enumsCoverTheSchema() throws {
		let orgRoles = try #require(
			((((try Self.response("me")["properties"] as? [String: Any])?["orgs"] as? [String: Any])?["items"]
				as? [String: Any])?["properties"] as? [String: Any])?["role"] as? [String: Any])
		for role in try #require(orgRoles["enum"] as? [String]) {
			#expect(OrgRole(rawValue: role) != nil, "role \(role)")
		}
	}

	@Test func theOtherPublishedSchemasAreThere() throws {
		for name in ["agent-definition.v1.schema.json", "agent-definition.v1.input.schema.json", "hare-settings-response.schema.json"] {
			#expect(try Self.schema(name)["$schema"] as? String == "https://json-schema.org/draft/2020-12/schema")
		}
	}
}

/// A small JSON Schema walker for the subset zod emits for the contract (object, array, string, number,
/// boolean, null, enum, const, records, and unions through `type` lists, `anyOf` or `oneOf`).
enum SchemaInstance {
	static func branches(_ node: [String: Any]) -> [[String: Any]]? {
		(node["anyOf"] ?? node["oneOf"]) as? [[String: Any]]
	}

	static func types(_ node: [String: Any]) -> [String] {
		if let one = node["type"] as? String { return [one] }
		if let branches = branches(node) { return branches.flatMap(types) }
		return node["type"] as? [String] ?? []
	}

	/// For a union, the first branch that takes a value of this JSON type.
	static func branch(_ node: [String: Any], for type: String) -> [String: Any] {
		guard let branches = branches(node) else { return node }
		return branches.first { types($0).contains(type) || (type == "number" && types($0).contains("integer")) } ?? node
	}

	static func build(_ node: [String: Any], nulls: Bool) -> Any {
		let types = types(node)
		if nulls, types.contains("null") { return NSNull() }
		if let branches = branches(node),
			let first = branches.first(where: { !self.types($0).contains("null") })
		{
			return build(first, nulls: nulls)
		}
		if let value = node["const"] { return value }
		if let values = node["enum"] as? [Any], let first = values.first { return first }
		switch types.first(where: { $0 != "null" }) {
		case "object":
			let properties = node["properties"] as? [String: [String: Any]] ?? [:]
			return properties.mapValues { build($0, nulls: nulls) }
		case "array":
			return [build(node["items"] as? [String: Any] ?? [:], nulls: nulls)]
		case "string": return "x"
		case "number", "integer": return 1
		case "boolean": return true
		default: return NSNull()
		}
	}

	static func mismatches(_ value: Any, _ node: [String: Any], path: String) -> [String] {
		let types = types(node)
		if value is NSNull { return types.contains("null") ? [] : ["\(path): null not allowed"] }
		if let values = node["enum"] as? [String], let string = value as? String, !values.contains(string) {
			return ["\(path): \(string) not in \(values)"]
		}
		if let const = node["const"] as? String, value as? String != const { return ["\(path): not \(const)"] }
		switch value {
		case let object as [String: Any]:
			guard types.contains("object") else { return ["\(path): unexpected object"] }
			let node = branch(node, for: "object")
			if let values = node["additionalProperties"] as? [String: Any] {
				return object.flatMap { mismatches($0.value, values, path: "\(path).\($0.key)") }
			}
			let properties = node["properties"] as? [String: [String: Any]] ?? [:]
			let required = Set(node["required"] as? [String] ?? [])
			var problems = Set(object.keys).subtracting(properties.keys).map { "\(path).\($0): not in schema" }
			problems += required.subtracting(object.keys).map { "\(path).\($0): required but not encoded" }
			for (key, child) in object {
				if let schema = properties[key] { problems += mismatches(child, schema, path: "\(path).\(key)") }
			}
			return problems
		case let array as [Any]:
			guard types.contains("array") else { return ["\(path): unexpected array"] }
			let node = branch(node, for: "array")
			return array.flatMap { mismatches($0, node["items"] as? [String: Any] ?? [:], path: "\(path)[]") }
		case is String:
			return types.contains("string") || node["const"] != nil || node["enum"] != nil ? [] : ["\(path): unexpected string"]
		case let number as NSNumber:
			let isBool = CFGetTypeID(number) == CFBooleanGetTypeID()
			let ok = isBool ? types.contains("boolean") : (types.contains("number") || types.contains("integer"))
			return ok ? [] : ["\(path): unexpected \(isBool ? "boolean" : "number")"]
		default:
			return ["\(path): unexpected value"]
		}
	}
}
