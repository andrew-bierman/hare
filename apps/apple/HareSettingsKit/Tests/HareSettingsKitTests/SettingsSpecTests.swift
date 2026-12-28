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

	@Test func theStubSpecRendersWithAFallbackForUnknownTypes() async throws {
		let model = SpecSettingsModel(client: StubHareClient(signedIn: true), orgID: "org_personal", agentID: "agent_assistant")
		await model.load()
		let spec = try #require(model.renderModel?.spec)
		#expect(spec.elements.values.contains { !HareSettingsCatalog.types.contains($0.type) })
		#expect(HareSettingsCatalog.registry().canRender("FutureWidget"))
	}
}

/// Serves one spec; records saves, or refuses them the way `/api/v1` does.
private actor SpecClient: HareClient {
	let response: SettingsSpecResponse
	let refuse: Bool
	private(set) var saved: HareKit.JSONValue?

	init(response: SettingsSpecResponse, refuse: Bool = false) {
		self.response = response
		self.refuse = refuse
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
}
