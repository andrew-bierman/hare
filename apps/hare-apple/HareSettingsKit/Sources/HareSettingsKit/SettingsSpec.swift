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
	@ObservationIgnored private var subscription: StateSubscription?

	private let client: any HareClient
	private let orgID: Org.ID
	private let agentID: Agent.ID

	public init(client: any HareClient, orgID: Org.ID, agentID: Agent.ID) {
		self.client = client
		self.orgID = orgID
		self.agentID = agentID
	}

	public var canEdit: Bool { response?.canEdit ?? false }
	public var versionNumber: Int? { [savedVersion, response?.agent.versionNumber].compactMap(\.self).max() }

	/// The definition as the form has it now.
	public var draft: HareKit.JSONValue {
		_ = revision
		guard let value = renderModel?.store.get("/definition") else { return .null }
		return Self.convert(value) ?? .null
	}

	public var isDirty: Bool { draft != saved }
	public var canSave: Bool { canEdit && isDirty && !isSaving }

	/// URLs of MCP servers currently configured in the form draft.
	public var configuredMcpUrls: Set<String> {
		let items = draft["mcp"]?["servers"]?.array ?? []
		return Set(items.compactMap { $0["url"]?.string })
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
		let base = String(suggested.prefix(32)).trimmingCharacters(in: CharacterSet(charactersIn: "-"))
		let fallback = base.isEmpty ? "mcp-server" : base
		if !taken.contains(fallback) { return fallback }
		for index in 2..<100 {
			let suffix = "-\(index)"
			let prefix = String(fallback.prefix(32 - suffix.count))
				.trimmingCharacters(in: CharacterSet(charactersIn: "-"))
			let candidate = "\(prefix)\(suffix)"
			if !taken.contains(candidate) { return candidate }
		}
		return fallback
	}

	public func load() async {
		loadError = nil
		do {
			apply(try await client.settingsSpec(orgId: orgID, agentId: agentID))
		} catch {
			loadError = error.localizedDescription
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
		guard let spec: Spec = Self.convert(SettingsArrangement.arrange(response.spec)) else {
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
		revision += 1
	}

	/// Between HareKit's and json-render's JSON types (and `Spec`), through their shared encoding.
	static func convert<T: Decodable>(_ value: some Encodable) -> T? {
		guard let data = try? JSONEncoder().encode(value) else { return nil }
		return try? JSONDecoder().decode(T.self, from: data)
	}
}
