import Foundation
import Observation

/// How a settings row is edited, resolved from the layout and the schema.
public enum SettingsControl: Equatable, Sendable {
	case schema(SchemaControl)
	case catalog(CatalogKind)
	case speaker
	case effort
	/// The schema doesn't have this field, or has it in a kind the form doesn't edit.
	case readOnly
}

/// The settings form for one agent: the active definition from `/api/v1`, edited by schema path and saved
/// as a new version. Members see it read-only; the server validates every save as web settings do.
@MainActor
@Observable
public final class AgentSettingsModel {
	public private(set) var isLoading = false
	public private(set) var loadError: String?
	public private(set) var response: AgentDefinitionResponse?
	public private(set) var schema = DefinitionSchema([:])
	public private(set) var catalogs: [CatalogKind: [CatalogModel]] = [:]
	/// The form's values; `saved` is the active version.
	public private(set) var draft: JSONValue = [:]
	public private(set) var saved: JSONValue = [:]
	public private(set) var isSaving = false
	/// The server's refusal of the last save, shown as is.
	public private(set) var saveError: String?
	public private(set) var savedVersion: Int?

	private let client: any HareClient
	private let orgID: Org.ID
	private let agentID: Agent.ID

	public init(client: any HareClient, orgID: Org.ID, agentID: Agent.ID) {
		self.client = client
		self.orgID = orgID
		self.agentID = agentID
	}

	public var canEdit: Bool { response?.canEdit ?? false }
	public var isDirty: Bool { draft != saved }
	public var canSave: Bool { canEdit && isDirty && !isSaving && problems.isEmpty }
	public var versionNumber: Int? { [savedVersion, response?.agent.versionNumber].compactMap(\.self).max() }

	public func load() async {
		isLoading = true
		defer { isLoading = false }
		do {
			async let schema = client.definitionSchema()
			async let chat = client.catalog(.chat)
			async let tts = client.catalog(.tts)
			async let stt = client.catalog(.stt)
			async let definition = client.agentDefinition(orgId: orgID, agentId: agentID)
			self.schema = DefinitionSchema(try await schema)
			catalogs = [.chat: try await chat, .tts: try await tts, .stt: try await stt]
			apply(try await definition)
			loadError = nil
		} catch {
			loadError = error.localizedDescription
		}
	}

	private func apply(_ response: AgentDefinitionResponse) {
		self.response = response
		saved = response.definition
		draft = response.definition
	}

	// MARK: - Fields

	public func control(for field: SettingsField) -> SettingsControl {
		guard let node = schema.node(at: field.path) else { return .readOnly }
		let derived = DefinitionSchema.control(for: node)
		switch field.source {
		case .schema:
			return derived == .unsupported ? .readOnly : .schema(derived)
		case .catalog(let kind):
			guard case .text = derived else { return .readOnly }
			return .catalog(kind)
		case .speaker:
			guard case .text = derived else { return .readOnly }
			return .speaker
		case .effort:
			guard case .choice = derived else { return .readOnly }
			return .effort
		}
	}

	public func value(_ field: SettingsField) -> JSONValue? {
		draft.value(at: field.path)
	}

	/// Sets a field, then keeps dependent fields saveable as web settings do: a chat model that doesn't take
	/// the chosen effort goes back to the provider default, and a TTS model gets one of its own speakers.
	public func set(_ value: JSONValue, for field: SettingsField) {
		guard canEdit else { return }
		draft.set(value, at: field.path)
		switch field.path {
		case ["model", "id"]:
			let chosen = draft.value(at: ["model", "reasoningEffort"])?.string ?? Effort.providerDefault
			if chosen != Effort.providerDefault, !efforts(for: value.string).contains(chosen) {
				draft.set(.string(Effort.providerDefault), at: ["model", "reasoningEffort"])
			}
		case ["voice", "tts", "model"]:
			let speakers = speakers
			let speaker = draft.value(at: ["voice", "tts", "speaker"])?.string ?? ""
			if !speakers.contains(speaker) { draft.set(.string(speakers.first ?? ""), at: ["voice", "tts", "speaker"]) }
		default: break
		}
	}

	public func discard() {
		draft = saved
		saveError = nil
	}

	/// Client-side checks from the schema's bounds and patterns, by field id. The server checks again.
	public var problems: [String: String] {
		var problems: [String: String] = [:]
		for section in SettingsTab.allCases.flatMap(\.sections) {
			for field in section.fields {
				if let problem = problem(field) { problems[field.id] = problem }
			}
		}
		return problems
	}

	public func problem(_ field: SettingsField) -> String? {
		guard case .schema(let control) = control(for: field), let value = value(field) else { return nil }
		switch control {
		case .number(let bounds): return value.number.flatMap(bounds.problem)
		case .text(let rules): return value.string.flatMap(rules.problem)
		case .list(let rules):
			let items = value.array ?? []
			if let max = rules.maxItems, items.count > max { return "At most \(max)." }
			for item in items {
				for key in rules.keys {
					if let problem = rules.items[key]?.problem(item[key]?.string ?? "") { return "\(key): \(problem)" }
				}
			}
			return nil
		default: return nil
		}
	}

	// MARK: - Catalog

	public func models(_ kind: CatalogKind) -> [CatalogModel] {
		catalogs[kind] ?? []
	}

	public func efforts(for modelID: String?) -> [String] {
		models(.chat).first { $0.id == modelID }?.efforts ?? []
	}

	/// The chosen TTS model's speakers.
	public var speakers: [String] {
		let tts = draft.value(at: ["voice", "tts", "model"])?.string
		return models(.tts).first { $0.id == tts }?.voices ?? []
	}

	/// The effort a turn sends to `modelID` with the form's chosen effort (L1).
	public func sentEffort(modelID: String?) -> String {
		Effort.effective(
			chosen: draft.value(at: ["model", "reasoningEffort"])?.string ?? Effort.providerDefault,
			efforts: efforts(for: modelID))
	}

	// MARK: - Save

	/// Posts the draft as a new version; on success reloads the active definition.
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
		if let reloaded = try? await client.agentDefinition(orgId: orgID, agentId: agentID) { apply(reloaded) }
	}
}

/// Reasoning effort as hare sends it (`effectiveEffort` in @hare/definition).
public enum Effort {
	public static let providerDefault = "provider-default"

	/// The chosen level while the model takes it, else the model's lowest level other than "none"; for a model
	/// with no listed efforts, `provider-default` (nothing is sent). "none" only when chosen and taken.
	public static func effective(chosen: String, efforts: [String]) -> String {
		if chosen != providerDefault, efforts.contains(chosen) { return chosen }
		return efforts.first { $0 != "none" } ?? providerDefault
	}

	public static func label(_ effort: String) -> String {
		switch effort {
		case providerDefault: "Provider default (hare can't set this)"
		case "none": "Off"
		default: effort.prefix(1).uppercased() + effort.dropFirst()
		}
	}
}

/// Prices as hare-web shows them (`format.ts`).
public enum Price {
	/// Integer micro-USD as dollars: 270000 → "$0.27", 1500 → "$0.0015".
	public static func usd(_ microUSD: Int) -> String {
		let usd = Double(microUSD) / 1_000_000
		let formatter = NumberFormatter()
		formatter.locale = Locale(identifier: "en_US")
		formatter.numberStyle = .decimal
		formatter.minimumFractionDigits = 2
		formatter.maximumFractionDigits = usd < 0.01 ? 4 : 2
		return "$" + (formatter.string(from: NSNumber(value: usd)) ?? String(usd))
	}

	/// "$0.60 in · $2.50 out / 1M tokens · 256K context".
	public static func chat(_ model: CatalogModel) -> String {
		var parts: [String] = []
		if let input = model.price["input"], let output = model.price["output"] {
			parts.append("\(usd(input)) in · \(usd(output)) out / 1M tokens")
		}
		if let tokens = model.contextWindow, tokens > 0 {
			parts.append(
				tokens >= 1_000_000
					? "\(NumberFormatter.localizedString(from: NSNumber(value: (Double(tokens) / 100_000).rounded() / 10), number: .decimal))M context"
					: "\(Int((Double(tokens) / 1000).rounded()))K context")
		}
		return parts.joined(separator: " · ")
	}

	/// "$0.015 per 1k characters", or "Price not listed".
	public static func voice(_ model: CatalogModel) -> String {
		let parts = model.price.sorted { $0.key < $1.key }.map { "\(usd($0.value)) \($0.key)" }
		return parts.isEmpty ? "Price not listed" : parts.joined(separator: ", ")
	}
}
