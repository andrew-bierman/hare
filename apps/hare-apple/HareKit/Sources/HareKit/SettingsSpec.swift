import Foundation
import JSONRenderCore
import JSONRenderSwiftUI
import Observation

/// `GET /api/v1/orgs/{orgId}/agents/{agentId}/settings-spec`: the settings screen as one json-render spec
/// (J1), built by hare-web from the definition JSON Schema, the live catalog and the effective values. The
/// layout ships server-side; the app only maps the hare catalog to native controls (`HareSettingsCatalog`).
public struct SettingsSpecResponse: Decodable, Sendable {
	public struct AgentInfo: Decodable, Sendable {
		public let id: String
		public let name: String
		public let versionNumber: Int?
	}

	public let agent: AgentInfo
	public let canEdit: Bool
	public let spec: JSONValue

	public init(agent: AgentInfo, canEdit: Bool, spec: JSONValue) {
		self.agent = agent
		self.canEdit = canEdit
		self.spec = spec
	}
}

extension SettingsSpecResponse.AgentInfo {
	public init(id: String, name: String, versionNumber: Int?) {
		self.id = id
		self.name = name
		self.versionNumber = versionNumber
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
	private var saved: JSONValue = .null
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
	public var draft: JSONValue {
		_ = revision
		guard let value = renderModel?.store.get("/definition") else { return .null }
		return Self.convert(value) ?? .null
	}

	public var isDirty: Bool { draft != saved }
	public var canSave: Bool { canEdit && isDirty && !isSaving }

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
		guard let spec: Spec = Self.convert(response.spec) else {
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

#if canImport(SwiftUI)
	import SwiftUI

	/// Renders the loaded settings spec with `HareSettingsCatalog`.
	public struct SettingsSpecForm: View {
		@ObservedObject var model: JSONRenderModel

		public init(model: JSONRenderModel) {
			self.model = model
		}

		public var body: some View {
			if let tree = model.tree() {
				tree.content
			}
		}
	}
#endif
