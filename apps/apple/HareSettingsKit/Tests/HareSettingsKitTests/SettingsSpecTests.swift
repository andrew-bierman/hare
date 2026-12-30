import Foundation
import HareKit
import JSONRenderCore
import Testing

@testable import HareSettingsKit

private let repoRoot = URL(fileURLWithPath: #filePath)
	.deletingLastPathComponent()
	.deletingLastPathComponent()
	.deletingLastPathComponent()
	.deletingLastPathComponent()
	.deletingLastPathComponent()
	.deletingLastPathComponent()

/// `packages/definition/schema/settings-spec.example.json`: the spec hare-web's `buildSettingsSpec` builds, kept
/// current by its snapshot test, so these tests break when the server layout outgrows the native catalog.
private func example() throws -> SettingsSpecResponse {
	let url = repoRoot.appending(path: "packages/definition/schema/settings-spec.example.json")
	return try JSONDecoder().decode(SettingsSpecResponse.self, from: Data(contentsOf: url))
}

@MainActor
private func loaded(_ client: SpecClient) async -> SpecSettingsModel {
	let model = SpecSettingsModel(client: client, orgID: "org_personal", agentID: "agent_a")
	await model.load()
	return model
}

@MainActor
struct SettingsSpecTests {
	@Test func theServerSpecUsesOnlyNativeComponents() throws {
		let spec: Spec = try #require(SpecSettingsModel.convert(try example().spec))
		let types = Set(spec.elements.values.map(\.type))
		#expect(types.isSubset(of: Set(HareSettingsCatalog.types)), "unmapped: \(types.subtracting(HareSettingsCatalog.types))")
		for (id, element) in spec.elements {
			for child in element.children ?? [] { #expect(spec.elements[child] != nil, "\(id) → \(child)") }
		}
	}

	@Test func everyBindingPointsIntoTheDefinition() throws {
		let response = try example()
		let spec: Spec = try #require(SpecSettingsModel.convert(response.spec))
		let store = StateStore(spec: spec)
		var bound = 0
		for element in spec.elements.values {
			guard case .object(let binding)? = element.props["value"], let path = binding["$bindState"]?.stringValue else { continue }
			#expect(path.hasPrefix("/definition/"))
			// Optional fields may be absent from the stored definition, but their parent must exist.
			let parent = String(path[..<(path.lastIndex(of: "/") ?? path.endIndex)])
			#expect(store.get(parent) != nil, "\(path)")
			bound += 1
		}
		#expect(bound > 30)
	}

	/// Chat and speech models can be typed in, and a new voice model resets a speaker it does not have.
	@Test func modelPickersTakeACustomModel() throws {
		let spec: Spec = try #require(SpecSettingsModel.convert(try example().spec))
		for id in ["model.id", "model.fallbackId", "voice.tts.model", "voice.stt.model"] {
			let props = try #require(spec.elements[id]?.props)
			#expect(props["custom"]?.objectValue?["label"]?.stringValue == "Custom Model", "\(id)")
			let values = props["options"]?.arrayValue?.compactMap { $0.objectValue?["value"]?.stringValue } ?? []
			#expect(values.contains { $0.hasPrefix("openai/") }, "\(id)")
		}
		let resets = try #require(spec.elements["voice.tts.model"]?.props["resets"]?.objectValue)
		#expect(resets["path"]?.stringValue == "/definition/voice/tts/speaker")
		#expect(resets["options"]?.objectValue?["openai/tts-1"]?.arrayValue?.first?.stringValue == "alloy")
		#expect(spec.elements["voice.tts.speaker"]?.props["textWhenUnlisted"]?.boolValue == true)
	}

	@Test func loadsAndStartsClean() async throws {
		let model = await loaded(SpecClient(response: try example()))
		#expect(model.loadError == nil)
		#expect(model.renderModel != nil)
		#expect(model.canEdit)
		#expect(!model.isDirty)
		#expect(model.versionNumber == 1)
	}

	@Test func anEditSavesTheEditedDefinitionAsANewVersion() async throws {
		let client = SpecClient(response: try example())
		let model = await loaded(client)
		model.renderModel?.store.set("/definition/tools/webSearch", .bool(false))
		#expect(model.isDirty)
		#expect(model.canSave)
		await model.save()
		let sent = try #require(await client.saved)
		#expect(sent["tools"]?["webSearch"] == .bool(false))
		#expect(model.saveError == nil)
		#expect(model.versionNumber == 2)
	}

	@Test func aRefusedSaveKeepsTheEditsAndShowsWhy() async throws {
		let client = SpecClient(response: try example(), refuse: true)
		let model = await loaded(client)
		model.renderModel?.store.set("/definition/name", .string("Renamed"))
		await model.save()
		#expect(model.saveError == "Model @cf/x/y is not offered.")
		#expect(model.isDirty)
		model.discard()
		#expect(!model.isDirty)
		#expect(model.saveError == nil)
	}

	@Test func aMemberCannotSave() async throws {
		let member = try example()
		let model = await loaded(SpecClient(response: SettingsSpecResponse(agent: member.agent, canEdit: false, spec: member.spec)))
		model.renderModel?.store.set("/definition/name", .string("Renamed"))
		#expect(!model.canSave)
	}

	/// Live models from the org's active BYOK keys join the chat pickers, after the static spec
	/// options and without duplicating them. Speech pickers keep their static catalog options.
	@Test func liveProviderModelsJoinChatModelPickers() async throws {
		let live = [
			OrgProviderModelsResponse.ProviderModel(id: "openai/gpt-6.3-astra", label: "GPT Astra Listed"),
			OrgProviderModelsResponse.ProviderModel(id: "openai/gpt-live", label: "GPT Live"),
			OrgProviderModelsResponse.ProviderModel(id: "openai/gpt-live", label: "GPT Live Duplicate"),
		]
		let keys = [
			OrgProviderKey(id: "key_openai", organizationId: "org_personal", provider: "openai", last4: "1234"),
			OrgProviderKey(
				id: "key_anthropic", organizationId: "org_personal", provider: "anthropic", last4: "5678",
				status: .revoked),
		]
		let client = SpecClient(
			response: try example(), providerKeys: keys, modelsByProvider: ["openai": live])
		let model = await loaded(client)
		#expect(model.loadError == nil)
		let spec = try #require(model.renderModel?.spec)
		for id in ["model.id", "model.fallbackId"] {
			let rawOptions: [HareKit.JSONValue] = try #require(
				SpecSettingsModel.convert(spec.elements[id]?.props["options"]))
			let options = ProviderModelMerge.options(fromSpec: rawOptions)
			let astra = options.filter { $0.id == "openai/gpt-6.3-astra" }
			#expect(astra.count == 1, "\(id) should keep one static entry")
			#expect(astra.first?.label == "gpt-6.3-astra", "\(id) should keep the static label")
			let liveOption = try #require(options.first { $0.id == "openai/gpt-live" }, "\(id)")
			#expect(liveOption.label == "GPT Live")
			#expect(liveOption.detail == "openai/gpt-live")
			#expect(options.filter { $0.id == "openai/gpt-live" }.count == 1, "\(id) should dedupe live models")
		}
		#expect(await client.requestedProviders == ["openai"], "revoked keys should not be queried")
		for id in ["voice.tts.model", "voice.stt.model", "voice.live.model"] {
			let values = (spec.elements[id]?.props["options"]?.arrayValue ?? [])
				.compactMap { $0.objectValue?["value"]?.stringValue }
			#expect(!values.contains("openai/gpt-live"), "\(id) should keep static speech options")
		}
	}

	/// Saving and reloading the spec keeps the live models in the pickers.
	@Test func liveProviderModelsSurviveSave() async throws {
		let live = [OrgProviderModelsResponse.ProviderModel(id: "openai/gpt-live", label: "GPT Live")]
		let keys = [
			OrgProviderKey(id: "key_openai", organizationId: "org_personal", provider: "openai", last4: "1234")
		]
		let client = SpecClient(
			response: try example(), providerKeys: keys, modelsByProvider: ["openai": live])
		let model = await loaded(client)
		model.renderModel?.store.set("/definition/name", .string("Renamed"))
		await model.save()
		#expect(model.saveError == nil)
		#expect(model.versionNumber == 2)
		#expect(model.draft["name"]?.string == "Renamed")
		let spec = try #require(model.renderModel?.spec)
		let rawOptions: [HareKit.JSONValue] = try #require(
			SpecSettingsModel.convert(spec.elements["model.id"]?.props["options"]))
		let options = ProviderModelMerge.options(fromSpec: rawOptions)
		#expect(options.contains { $0.id == "openai/gpt-live" })
	}

	/// A failed live model lookup never blocks the settings form or its static options.
	@Test func failedProviderModelsKeepStaticOptions() async throws {
		let keys = [
			OrgProviderKey(id: "key_openai", organizationId: "org_personal", provider: "openai", last4: "1234")
		]
		let client = SpecClient(response: try example(), providerKeys: keys, failProviderModels: true)
		let model = await loaded(client)
		#expect(model.loadError == nil)
		let spec = try #require(model.renderModel?.spec)
		let rawOptions: [HareKit.JSONValue] = SpecSettingsModel.convert(spec.elements["model.id"]?.props["options"]) ?? []
		let values = ProviderModelMerge.options(fromSpec: rawOptions).map(\.id)
		#expect(values.contains("openai/gpt-6.3-astra"))
		#expect(!values.contains("openai/gpt-live"))
	}

	/// Loading with live BYOK provider models populates them in a single apply pass and starts clean.
	@Test func loadWithLiveProviderModelsStartsCleanInOneApply() async throws {
		let live = [OrgProviderModelsResponse.ProviderModel(id: "openai/gpt-live", label: "GPT Live")]
		let keys = [
			OrgProviderKey(id: "key_openai", organizationId: "org_personal", provider: "openai", last4: "1234")
		]
		let client = SpecClient(
			response: try example(), providerKeys: keys, modelsByProvider: ["openai": live])
		let model = await loaded(client)
		#expect(model.loadError == nil)
		#expect(model.applyCount == 1)
		#expect(!model.isDirty)
		#expect(!model.canSave)
		let spec = try #require(model.renderModel?.spec)
		let rawOptions: [HareKit.JSONValue] = try #require(
			SpecSettingsModel.convert(spec.elements["model.id"]?.props["options"]))
		#expect(ProviderModelMerge.options(fromSpec: rawOptions).contains { $0.id == "openai/gpt-live" })
	}

	@Test func savedMcpServerNamesExcludeUnsavedDraftServers() async throws {
		let model = await loaded(SpecClient(response: try example()))
		#expect(model.savedMcpServerNames.isEmpty)
		let entry = McpCatalogEntry(
			id: "github", name: "github", title: "GitHub", description: "Issues and pull requests",
			url: "https://mcp.github.com", transport: "streamable-http")
		let added = try #require(model.addMcpServer(entry))
		#expect(model.configuredMcpServerNames == [added])
		#expect(model.savedMcpServerNames.isEmpty)
		await model.save()
		#expect(model.saveError == nil)
		#expect(model.savedMcpServerNames == [added])
	}

	@Test func theStubSpecRendersWithAFallbackForUnknownTypes() async throws {
		let model = SpecSettingsModel(client: StubHareClient(signedIn: true), orgID: "org_personal", agentID: "agent_assistant")
		await model.load()
		let spec = try #require(model.renderModel?.spec)
		#expect(spec.elements.values.contains { !HareSettingsCatalog.types.contains($0.type) })
		#expect(HareSettingsCatalog.registry().canRender("FutureWidget"))
	}

	@Test func exampleSpecCarriesRecommendationsAndAppliesThemExplicitly() async throws {
		let model = await loaded(SpecClient(response: try example()))
		let spec = try #require(model.renderModel?.spec)
		let compactProps = try #require(spec.elements["session.compactAfterTokens"]?.props)
		#expect(compactProps["recommended"]?.doubleValue == 80_000)
		#expect(compactProps["min"]?.doubleValue == 4_000)
		#expect(compactProps["max"]?.doubleValue == 128_000)

		let memoryProps = try #require(spec.elements["memory.maxTokens"]?.props)
		#expect(memoryProps["recommended"]?.doubleValue == 4_000)
		#expect(memoryProps["min"]?.doubleValue == 100)
		#expect(memoryProps["max"]?.doubleValue == 16_000)

		let byModel = try #require(spec.elements["settings"]?.props["recommendationsByModel"]?.objectValue)
		#expect(!byModel.isEmpty)

		model.renderModel?.store.set("/definition/memory/maxTokens", .number(12_000))
		#expect(model.draft["memory"]?["maxTokens"]?.number == 12_000)

		let firstModelID = try #require(spec.elements["model.id"]?.props["options"]?.arrayValue?.first?.objectValue?["value"]?.stringValue)
		model.applyRecommendations(for: firstModelID)
		#expect(model.draft["memory"]?["maxTokens"]?.number == 4_000)
		#expect(model.isDirty)
	}

	@Test func catalogRegistersAllCoreSettingsComponents() {
		let expected = [
			"Form", "Page", "Section", "Disclosure",
			"Toggle", "Stepper", "Picker", "TextField", "ListEditor", "Notice",
		]
		let registry = HareSettingsCatalog.registry()
		for type in expected {
			#expect(HareSettingsCatalog.types.contains(type))
			#expect(registry.canRender(type))
		}
	}

	@Test func directRenderValueConversionMatchesCodableAndTracksConfiguredMcpUrls() async throws {
		let model = await loaded(SpecClient(response: try example()))
		let renderDef = try #require(model.renderModel?.store.get("/definition"))
		let viaCodable: HareKit.JSONValue = try #require(SpecSettingsModel.convert(renderDef))
		#expect(SpecSettingsModel.fromRenderValue(renderDef) == viaCodable)
		#expect(model.draft == viaCodable)

		let first = McpCatalogEntry(
			id: "gh-1", name: "github", title: "GitHub", description: "Issues",
			url: "https://mcp.github.com", transport: "streamable-http")
		let second = McpCatalogEntry(
			id: "gh-2", name: "github", title: "GitHub Enterprise", description: "Enterprise",
			url: "https://ghe.example.com/mcp", transport: "streamable-http")
		#expect(model.addMcpServer(first) == "github")
		#expect(model.addMcpServer(second) == "github-2")
		#expect(model.configuredMcpUrls == ["https://mcp.github.com", "https://ghe.example.com/mcp"])
		#expect(model.configuredMcpServerNames == ["github", "github-2"])
	}
}

/// Serves one spec; records saves, or refuses them the way `/api/v1` does.
private actor SpecClient: HareClient {
	let response: SettingsSpecResponse
	let refuse: Bool
	let storedProviderKeys: [OrgProviderKey]
	let modelsByProvider: [String: [OrgProviderModelsResponse.ProviderModel]]
	let failProviderModels: Bool
	private(set) var saved: HareKit.JSONValue?
	private(set) var requestedProviders: [String] = []

	init(
		response: SettingsSpecResponse,
		refuse: Bool = false,
		providerKeys: [OrgProviderKey] = [],
		modelsByProvider: [String: [OrgProviderModelsResponse.ProviderModel]] = [:],
		failProviderModels: Bool = false
	) {
		self.response = response
		self.refuse = refuse
		self.storedProviderKeys = providerKeys
		self.modelsByProvider = modelsByProvider
		self.failProviderModels = failProviderModels
	}

	func hasSession() async -> Bool { true }
	func signIn(using authenticate: WebAuthenticate) async throws {}
	func signInWithApple(_ credential: AppleSignInCredential) async throws {}
	func signOut() async {}
	func orgs() async throws -> [Org] { StubHareClient.sampleOrgs }
	func agents(orgId: Org.ID) async throws -> [Agent] { [] }
	func connectToken(orgId: Org.ID, agentId: Agent.ID) async throws -> ConnectToken { throw CancellationError() }
	func openChat(orgId: Org.ID, agentId: Agent.ID) async throws -> any ChatSocket { throw CancellationError() }
	func openVoice(orgId: Org.ID, agentId: Agent.ID) async throws -> any VoiceSocket { throw CancellationError() }
	func catalog(_ kind: CatalogKind) async throws -> [CatalogModel] { [] }
	func definitionSchema() async throws -> HareKit.JSONValue { [:] }
	func agentDefinition(orgId: Org.ID, agentId: Agent.ID) async throws -> AgentDefinitionResponse { throw CancellationError() }

	func settingsSpec(orgId: Org.ID, agentId: Agent.ID) async throws -> SettingsSpecResponse {
		guard let saved else { return response }
		var spec = response.spec
		spec["state"] = ["definition": saved]
		return SettingsSpecResponse(
			agent: .init(id: response.agent.id, name: response.agent.name, versionNumber: 2), canEdit: response.canEdit,
			spec: spec)
	}

	func saveVersion(orgId: Org.ID, agentId: Agent.ID, definition: HareKit.JSONValue) async throws -> SaveVersionResponse {
		if refuse { throw APIError.server(status: 400, error: "BAD_REQUEST", message: "Model @cf/x/y is not offered.") }
		saved = definition
		return SaveVersionResponse(versionId: "v2", versionNumber: 2)
	}

	func providerKeys(orgId: Org.ID) async throws -> [OrgProviderKey] {
		storedProviderKeys
	}

	func providerModels(orgId: Org.ID, provider: String) async throws -> OrgProviderModelsResponse {
		requestedProviders.append(provider)
		if failProviderModels {
			throw APIError.server(status: 502, error: "UPSTREAM", message: "List failed.")
		}
		return OrgProviderModelsResponse(models: modelsByProvider[provider] ?? [])
	}
}
