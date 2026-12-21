import Foundation
import Testing

@testable import HareKit

/// The published input schema, `packages/definition/schema/agent-definition.v1.input.schema.json`.
private func inputSchema() throws -> JSONValue {
	let url = ContractTests.repoRoot.appending(path: "packages/definition/schema/agent-definition.v1.input.schema.json")
	return try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url))
}

private func field(_ path: String) throws -> SettingsField {
	try #require(SettingsTab.allCases.flatMap(\.sections).flatMap(\.fields).first { $0.id == path })
}

@MainActor
private func loaded(org: Org.ID = "org_personal", agent: Agent.ID = "agent_assistant", client: (any HareClient)? = nil)
	async throws -> AgentSettingsModel
{
	let model = AgentSettingsModel(
		client: try client ?? StubHareClient(signedIn: true, schema: inputSchema()), orgID: org, agentID: agent)
	await model.load()
	#expect(model.loadError == nil)
	return model
}

@MainActor
struct SettingsFormTests {
	@Test func everyFieldRendersFromTheSchema() async throws {
		let model = try await loaded()
		for tab in SettingsTab.allCases where tab != .memory {
			#expect(!tab.sections.isEmpty, "\(tab)")
			for field in tab.sections.flatMap(\.fields) {
				#expect(model.control(for: field) != .readOnly, "\(field.id) has no editor in the schema")
			}
		}
		#expect(model.control(for: try field("model.id")) == .catalog(.chat))
		#expect(model.control(for: try field("model.reasoningEffort")) == .effort)
		#expect(model.control(for: try field("voice.tts.speaker")) == .speaker)
		#expect(model.control(for: try field("tools.webSearch")) == .schema(.toggle))
		#expect(model.control(for: try field("loop.messageConcurrency")) == .schema(.choice(["queue", "latest", "merge", "debounce"])))
		guard case .schema(.list(let servers)) = model.control(for: try field("mcp.servers")) else {
			Issue.record("mcp.servers is not a list")
			return
		}
		#expect(servers.keys == ["name", "url", "approval"])
		#expect(servers.maxItems == 10)
	}

	@Test func numbersTakeTheSchemaBounds() throws {
		let schema = DefinitionSchema(try inputSchema())
		let timeout = DefinitionSchema.control(for: try #require(schema.node(at: ["model", "requestTimeoutMs"])))
		guard case .number(let bounds) = timeout else { throw Failure("requestTimeoutMs is not a number") }
		#expect(bounds.integer && bounds.minimum == 10000 && bounds.maximum == 300_000)
		#expect(bounds.problem(5000) != nil)
		#expect(bounds.problem(60000) == nil)
		#expect(bounds.problem(60000.5) != nil)

		// `0 | 8000…2000000`: off, or a bounded integer.
		let guardNode = try #require(schema.node(at: ["session", "overflowGuardTokens"]))
		guard case .number(let overflow) = DefinitionSchema.control(for: guardNode) else { throw Failure("overflow guard") }
		#expect(overflow.problem(0) == nil)
		#expect(overflow.problem(100) != nil)
		#expect(overflow.stepperRange == 0...2_000_000)

		let cap = DefinitionSchema.control(for: try #require(schema.node(at: ["limits", "dailyCapUsd"])))
		guard case .number(let dollars) = cap else { throw Failure("dailyCapUsd") }
		#expect(!dollars.integer && dollars.problem(2.5) == nil && dollars.problem(1001) != nil)
	}

	@Test func anUnknownFieldKindFallsBackToAReadOnlyRow() async throws {
		var schema = try inputSchema()
		// A kind the form doesn't edit: a string-or-object union.
		schema.set(["anyOf": [["type": "string"], ["type": "object"]]], at: ["properties", "timezone"])
		let model = try await loaded(client: StubHareClient(signedIn: true, schema: schema))
		#expect(model.control(for: try field("timezone")) == .readOnly)
		#expect(model.value(try field("timezone")) == "UTC")
		// A field the schema doesn't have at all.
		schema.set(nil, at: ["properties", "limits"])
		let missing = try await loaded(client: StubHareClient(signedIn: true, schema: schema))
		#expect(missing.control(for: try field("limits.dailyCapUsd")) == .readOnly)
	}

	@Test func saveRoundTripsAsANewVersion() async throws {
		let model = try await loaded()
		#expect(model.canEdit && !model.isDirty && !model.canSave)
		model.set("Renamed", for: try field("name"))
		model.set(.number(90000), for: try field("model.requestTimeoutMs"))
		#expect(model.canSave)
		let draft = model.draft
		await model.save()
		#expect(model.saveError == nil)
		#expect(model.versionNumber == 2)
		#expect(model.saved == draft && !model.isDirty)
		#expect(model.value(try field("name")) == "Renamed")
	}

	@Test func aMemberSeesTheFormReadOnly() async throws {
		let model = try await loaded(org: "org_team", agent: "agent_support")
		#expect(!model.canEdit)
		model.set("Mine now", for: try field("name"))
		#expect(!model.isDirty && !model.canSave)
	}

	@Test func serverValidationErrorsAreShown() async throws {
		let client = RefusingClient(base: StubHareClient(signedIn: true, schema: try inputSchema()))
		let model = try await loaded(client: client)
		model.set("Renamed", for: try field("name"))
		await model.save()
		#expect(model.saveError == "Model @cf/x/y is not offered.")
		#expect(model.isDirty)
	}

	@Test func aFailedReloadAfterSaveDoesNotInviteADuplicateSave() async throws {
		let client = RefusingClient(base: StubHareClient(signedIn: true, schema: try inputSchema()), refuseSave: false)
		let model = try await loaded(client: client)
		await client.failReloads()
		model.set("Renamed", for: try field("name"))
		await model.save()
		#expect(model.saveError == nil)
		#expect(!model.isDirty && !model.canSave)
		#expect(model.versionNumber == 2)
	}

	@Test func anOutOfBoundsValueBlocksSave() async throws {
		let model = try await loaded()
		model.set(.number(1), for: try field("loop.maxSteps"))
		model.set(.number(99), for: try field("loop.maxSteps"))
		#expect(model.problems["loop.maxSteps"] != nil)
		#expect(!model.canSave)
	}

	@Test func changingModelsKeepsEffortAndSpeakerSaveable() async throws {
		let model = try await loaded()
		let effort = try field("model.reasoningEffort")
		model.set("high", for: effort)
		#expect(model.sentEffort(modelID: "@cf/moonshotai/kimi-k2.6") == "high")
		// Gemma takes no efforts: the choice goes back to the provider default, which is what is sent.
		model.set("@cf/google/gemma-4-26b-a4b-it", for: try field("model.id"))
		#expect(model.value(effort) == "provider-default")
		#expect(model.sentEffort(modelID: "@cf/google/gemma-4-26b-a4b-it") == "provider-default")
		// Kimi with no choice: its lowest level is sent.
		model.set("@cf/moonshotai/kimi-k2.6", for: try field("model.id"))
		#expect(model.sentEffort(modelID: "@cf/moonshotai/kimi-k2.6") == "low")

		model.set("nobody", for: try field("voice.tts.speaker"))
		model.set("@cf/deepgram/aura-1", for: try field("voice.tts.model"))
		#expect(model.value(try field("voice.tts.speaker")) == "asteria")
	}
}

struct EffortAndPriceTests {
	@Test func effectiveEffortMatchesTheDefinitionPackage() {
		#expect(Effort.effective(chosen: "provider-default", efforts: ["none", "low", "high"]) == "low")
		#expect(Effort.effective(chosen: "high", efforts: ["none", "low", "high"]) == "high")
		#expect(Effort.effective(chosen: "none", efforts: ["none", "low"]) == "none")
		#expect(Effort.effective(chosen: "max", efforts: ["low", "high"]) == "low")
		#expect(Effort.effective(chosen: "high", efforts: []) == "provider-default")
		#expect(Effort.effective(chosen: "provider-default", efforts: ["none"]) == "provider-default")
		#expect(Effort.label("provider-default") == "Provider default (hare can't set this)")
		#expect(Effort.label("none") == "Off")
		#expect(Effort.label("xhigh") == "Xhigh")
	}

	@Test func pricesReadAsOnTheWeb() {
		#expect(Price.usd(270_000) == "$0.27")
		#expect(Price.usd(1500) == "$0.0015")
		#expect(Price.usd(12_000_000) == "$12.00")
		let chat = CatalogModel(id: "m", label: "m", price: ["input": 600_000, "output": 2_500_000], contextWindow: 256_000)
		#expect(Price.chat(chat) == "$0.60 in · $2.50 out / 1M tokens · 256K context")
		let long = CatalogModel(id: "m", label: "m", price: ["input": 1, "output": 1], contextWindow: 1_048_576)
		#expect(Price.chat(long).hasSuffix("1M context"))
		#expect(Price.voice(CatalogModel(id: "t", label: "t", price: ["per 1k characters": 15000])) == "$0.02 per 1k characters")
		#expect(Price.voice(CatalogModel(id: "t", label: "t")) == "Price not listed")
	}
}

private struct Failure: Error, CustomStringConvertible {
	let description: String
	init(_ description: String) { self.description = description }
}

/// Serves the stub, but refuses every save the way `/api/v1` does.
private actor RefusingClient: HareClient {
	let base: StubHareClient
	let refuseSave: Bool
	private var reloadFails = false
	init(base: StubHareClient, refuseSave: Bool = true) {
		self.base = base
		self.refuseSave = refuseSave
	}

	func failReloads() { reloadFails = true }

	func hasSession() async -> Bool { true }
	func signIn(using authenticate: WebAuthenticate) async throws {}
	func signOut() async {}
	func orgs() async throws -> [Org] { try await base.orgs() }
	func agents(orgId: Org.ID) async throws -> [Agent] { try await base.agents(orgId: orgId) }
	func connectToken(orgId: Org.ID, agentId: Agent.ID) async throws -> ConnectToken { throw CancellationError() }
	func openChat(orgId: Org.ID, agentId: Agent.ID) async throws -> any ChatSocket { throw CancellationError() }
	func openVoice(orgId: Org.ID, agentId: Agent.ID) async throws -> any VoiceSocket { throw CancellationError() }
	func catalog(_ kind: CatalogKind) async throws -> [CatalogModel] { try await base.catalog(kind) }
	func definitionSchema() async throws -> JSONValue { try await base.definitionSchema() }

	func agentDefinition(orgId: Org.ID, agentId: Agent.ID) async throws -> AgentDefinitionResponse {
		if reloadFails { throw URLError(.notConnectedToInternet) }
		return try await base.agentDefinition(orgId: orgId, agentId: agentId)
	}

	func saveVersion(orgId: Org.ID, agentId: Agent.ID, definition: JSONValue) async throws -> SaveVersionResponse {
		if !refuseSave { return try await base.saveVersion(orgId: orgId, agentId: agentId, definition: definition) }
		throw APIError.server(status: 400, error: "BAD_REQUEST", message: "Model @cf/x/y is not offered.")
	}
}
