import Foundation
import HareKit
@_exported import HareSettingsUI
import JSONRenderCore
import JSONRenderSwiftUI
import Observation

extension AppModel {
	public func agentSettings(for agent: Agent) -> SpecSettingsModel? {
		guard let orgID = selectedOrgID else { return nil }
		return SpecSettingsModel(client: client, orgID: orgID, agentID: agent.id)
	}
}

/// Loads the spec, holds the json-render state the form edits, and saves `/definition` as a new version.
@MainActor
@Observable
public final class SpecSettingsModel {
	public private(set) var response: SettingsSpecResponse?
	public private(set) var loadError: String?
	public private(set) var isSaving = false
	public private(set) var saveError: String?
	public private(set) var savedVersion: Int?
	/// The json-render model behind the form; rebuilt on every load.
	public private(set) var renderModel: JSONRenderModel?
	/// The definition as last loaded or saved, to tell whether the form has changes.
	private var saved: HareKit.JSONValue = .null
	/// Bumped by the render model's state store, so `isDirty` re-evaluates as the form is edited.
	private var revision = 0
	/// Counts how many times `apply(_:)` rebuilt `renderModel` (for regression tests).
	@ObservationIgnored internal private(set) var applyCount = 0
	@ObservationIgnored private var subscription: StateSubscription?
	/// Live models listed by the org's active BYOK providers for the chat model pickers.
	@ObservationIgnored private var liveModels: [OrgProviderModelsResponse.ProviderModel] = []
	private static let liveChatModelPickerIDs = ["model.id", "model.fallbackId"]
	private static let dashCharacters = CharacterSet(charactersIn: "-")

	private let client: any HareClient
	private let orgID: Org.ID
	private let agentID: Agent.ID

	public init(client: any HareClient, orgID: Org.ID, agentID: Agent.ID) {
		self.client = client
		self.orgID = orgID
		self.agentID = agentID
	}

	public var canEdit: Bool { response?.canEdit ?? false }
	public var versionNumber: Int? {
		switch (savedVersion, response?.agent.versionNumber) {
		case (let a?, let b?): max(a, b)
		case (let a?, nil): a
		case (nil, let b?): b
		case (nil, nil): nil
		}
	}

	/// The definition as the form has it now.
	public var draft: HareKit.JSONValue {
		_ = revision
		guard let value = renderModel?.store.get("/definition") else { return .null }
		return Self.fromRenderValue(value)
	}

	public var isDirty: Bool { draft != saved }
	public var canSave: Bool { canEdit && isDirty && !isSaving }

	/// Applies the server-provided recommendations for `modelID` to the form store without saving.
	public func applyRecommendations(for modelID: String) {
		guard canEdit,
			let store = renderModel?.store,
			let rec = renderModel?.spec.elements["settings"]?.props["recommendationsByModel"]?
				.objectValue?[modelID]?.objectValue
		else { return }
		let updates: [(String, JSONRenderCore.JSONValue?)] = [
			("/definition/memory/maxTokens", rec["memory"]?.objectValue?["maxTokens"]?.objectValue?["recommended"]),
			("/definition/session/compactAfterTokens", rec["session"]?.objectValue?["compactAfterTokens"]?.objectValue?["recommended"]),
			("/definition/session/keepRecentTokens", rec["session"]?.objectValue?["keepRecentTokens"]?.objectValue?["recommended"]),
			("/definition/session/overflowGuardTokens", rec["session"]?.objectValue?["overflowGuardTokens"]?.objectValue?["recommended"]),
			("/definition/model/sampling/maxOutputTokens", rec["model"]?.objectValue?["sampling"]?.objectValue?["maxOutputTokens"]?.objectValue?["recommended"]),
			("/definition/model/sampling/temperature", rec["model"]?.objectValue?["sampling"]?.objectValue?["temperature"]?.objectValue?["recommended"]),
			("/definition/model/reasoningEffort", rec["model"]?.objectValue?["reasoningEffort"]?.objectValue?["recommended"]),
		]
		for (path, value) in updates {
			guard let value else { continue }
			store.set(path, value)
		}
	}

	/// URLs of MCP servers currently configured in the form draft.
	public var configuredMcpUrls: Set<String> {
		_ = revision
		guard let items = renderModel?.store.get("/definition/mcp/servers")?.arrayValue else { return [] }
		var urls = Set<String>()
		urls.reserveCapacity(items.count)
		for item in items {
			if let url = item.objectValue?["url"]?.stringValue {
				urls.insert(url)
			}
		}
		return urls
	}

	/// Names of MCP servers in the form draft, in definition order.
	public var configuredMcpServerNames: [String] {
		_ = revision
		guard let items = renderModel?.store.get("/definition/mcp/servers")?.arrayValue else { return [] }
		var seen = Set<String>()
		seen.reserveCapacity(items.count)
		var names: [String] = []
		names.reserveCapacity(items.count)
		for item in items {
			guard let name = item.objectValue?["name"]?.stringValue, !name.isEmpty,
				seen.insert(name).inserted
			else { continue }
			names.append(name)
		}
		return names
	}

	/// Names of MCP servers in the agent's last loaded or saved definition. Header secrets are keyed by
	/// saved server name, so unsaved additions are excluded until the definitions are saved.
	public var savedMcpServerNames: [String] {
		Self.mcpServerNames(in: saved)
	}

	private static func mcpServerNames(in definition: HareKit.JSONValue) -> [String] {
		let items = definition["mcp"]?["servers"]?.array ?? []
		var seen = Set<String>()
		seen.reserveCapacity(items.count)
		var names: [String] = []
		names.reserveCapacity(items.count)
		for item in items {
			guard let name = item["name"]?.string, !name.isEmpty, seen.insert(name).inserted else { continue }
			names.append(name)
		}
		return names
	}

	/// Appends a catalog MCP server to `/definition/mcp/servers`, picking a unique Hare-compatible name.
	@discardableResult
	public func addMcpServer(_ entry: McpCatalogEntry) -> String? {
		guard canEdit, let store = renderModel?.store else { return nil }
		var items = store.get("/definition/mcp/servers")?.arrayValue ?? []
		guard items.count < 10 else { return nil }
		if items.contains(where: { $0.objectValue?["url"]?.stringValue == entry.url }) {
			return nil
		}
		let taken = Set(items.compactMap { $0.objectValue?["name"]?.stringValue })
		let uniqueName = Self.uniqueMcpServerName(entry.name, taken: taken)
		items.append(.object([
			"name": .string(uniqueName),
			"url": .string(entry.url),
			"transport": .string(entry.transport),
			"approval": .string("auto"),
			"elicitation": .string("off"),
		]))
		store.set("/definition/mcp/servers", .array(items))
		return uniqueName
	}

	private static func uniqueMcpServerName(_ suggested: String, taken: Set<String>) -> String {
		let base = String(suggested.prefix(32)).trimmingCharacters(in: dashCharacters)
		let fallback = base.isEmpty ? "mcp-server" : base
		if !taken.contains(fallback) { return fallback }
		for index in 2..<100 {
			let suffix = "-\(index)"
			let prefix = String(fallback.prefix(32 - suffix.count))
				.trimmingCharacters(in: dashCharacters)
			let candidate = "\(prefix)\(suffix)"
			if !taken.contains(candidate) { return candidate }
		}
		return fallback
	}

	public func load() async {
		loadError = nil
		do {
			async let spec = client.settingsSpec(orgId: orgID, agentId: agentID)
			async let live = fetchLiveProviderModels()
			let loadedSpec = try await spec
			liveModels = await live
			apply(loadedSpec)
		} catch {
			loadError = error.localizedDescription
		}
	}

	private func fetchLiveProviderModels() async -> [OrgProviderModelsResponse.ProviderModel] {
		guard let keys = try? await client.providerKeys(orgId: orgID) else { return [] }
		let providers = Set(keys.filter { $0.status == .active }.map(\.provider)).sorted()
		guard !providers.isEmpty else { return [] }
		let client = self.client
		let orgID = self.orgID
		return await withTaskGroup(
			of: (provider: String, models: [OrgProviderModelsResponse.ProviderModel]).self
		) { group in
			for provider in providers {
				group.addTask {
					let models = (try? await client.providerModels(orgId: orgID, provider: provider))?.models ?? []
					return (provider, models)
				}
			}
			var byProvider: [String: [OrgProviderModelsResponse.ProviderModel]] = [:]
			for await result in group {
				byProvider[result.provider] = result.models
			}
			return providers.flatMap { byProvider[$0] ?? [] }
		}
	}

	/// Puts the form back to the saved definition.
	public func discard() {
		guard let response else { return }
		saveError = nil
		apply(response)
	}

	public func save() async {
		guard canSave else { return }
		isSaving = true
		defer { isSaving = false }
		let sent = draft
		do {
			savedVersion = try await client.saveVersion(orgId: orgID, agentId: agentID, definition: sent).versionNumber
		} catch {
			saveError = error.localizedDescription
			return
		}
		// The version exists now: the form is clean even if the reload below fails, so Save can't repeat it.
		saveError = nil
		saved = sent
		if let reloaded = try? await client.settingsSpec(orgId: orgID, agentId: agentID) { apply(reloaded) }
	}

	private func apply(_ response: SettingsSpecResponse) {
		let arranged = Self.injectingLiveModels(
			liveModels, into: SettingsArrangement.arrange(response.spec))
		guard let spec: Spec = Self.convert(arranged) else {
			loadError = "The settings layout couldn't be read."
			return
		}
		self.response = response
		let model = JSONRenderModel(spec: spec, registry: HareSettingsCatalog.registry())
		subscription = model.store.subscribe { [weak self] in
			Task { @MainActor in self?.revision += 1 }
		}
		renderModel = model
		saved = draft
		applyCount += 1
		revision += 1
	}

	/// Adds live BYOK provider models beside the static spec options in the chat model pickers.
	private static func injectingLiveModels(
		_ liveModels: [OrgProviderModelsResponse.ProviderModel], into spec: HareKit.JSONValue
	) -> HareKit.JSONValue {
		guard !liveModels.isEmpty, var elements = spec["elements"]?.object else { return spec }
		for id in liveChatModelPickerIDs {
			guard var element = elements[id],
				var props = element["props"]?.object,
				let staticOptions = props["options"]?.array
			else { continue }
			props["options"] = .array(
				ProviderModelMerge.merge(live: liveModels, staticSpec: staticOptions))
			element["props"] = .object(props)
			elements[id] = element
		}
		var updated = spec
		updated["elements"] = .object(elements)
		return updated
	}

	private static let sharedEncoder = JSONEncoder()
	private static let sharedDecoder = JSONDecoder()

	/// Directly converts a `JSONRenderCore.JSONValue` tree into `HareKit.JSONValue` without a JSON encode/decode round-trip.
	static func fromRenderValue(_ value: JSONRenderCore.JSONValue) -> HareKit.JSONValue {
		if let bool = value.boolValue { return .bool(bool) }
		if let number = value.doubleValue { return .number(number) }
		if let int = value.intValue { return .number(Double(int)) }
		if let string = value.stringValue { return .string(string) }
		if let array = value.arrayValue { return .array(array.map(fromRenderValue)) }
		if let object = value.objectValue {
			var result: [String: HareKit.JSONValue] = [:]
			result.reserveCapacity(object.count)
			for (k, v) in object {
				result[k] = fromRenderValue(v)
			}
			return .object(result)
		}
		return .null
	}

	/// Between HareKit's and json-render's JSON types (and `Spec`), through their shared encoding.
	static func convert<T: Decodable>(_ value: some Encodable) -> T? {
		guard let data = try? sharedEncoder.encode(value) else { return nil }
		return try? sharedDecoder.decode(T.self, from: data)
	}
}
