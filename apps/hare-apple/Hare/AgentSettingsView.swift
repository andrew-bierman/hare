import HareKit
import SwiftUI

/// An agent's settings: a `Form` built from the definition JSON Schema, with the same tabs and fields as
/// hare-web's settings page. Pickers come from the live catalog with prices. Owners and admins save a new
/// version; members see the form read-only but can still edit their own memory. Stock SwiftUI only.
struct AgentSettingsView: View {
	let agent: Agent
	/// The open chat, for the member's memory callables.
	let session: ChatSession?
	/// Closes the inspector; a sheet dismisses itself.
	var close: (() -> Void)?
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@State private var model: AgentSettingsModel?
	@State private var tab = SettingsTab.model
	@State private var noOrg = false

	var body: some View {
		NavigationStack {
			Group {
				if let model, model.response != nil {
					SettingsForm(model: model, session: session, tab: $tab)
				} else if let error = model?.loadError ?? (noOrg ? "No organization is selected." : nil) {
					ContentUnavailableView {
						Label("Couldn't Load Settings", systemImage: "exclamationmark.triangle")
					} description: {
						Text(error)
					} actions: {
						Button("Try Again") { Task { await model?.load() } }
					}
				} else {
					ProgressView()
				}
			}
			.navigationTitle("\(agent.name) Settings")
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					Button("Done") { if let close { close() } else { dismiss() } }
				}
			}
		}
		.task(id: agent.id) {
			let model = app.agentSettings(for: agent)
			self.model = model
			noOrg = model == nil
			await model?.load()
		}
	}
}

private struct SettingsForm: View {
	@Bindable var model: AgentSettingsModel
	let session: ChatSession?
	@Binding var tab: SettingsTab

	var body: some View {
		Form {
			Section {
				Picker("Section", selection: $tab) {
					ForEach(SettingsTab.allCases) { Text($0.title).tag($0) }
				}
				.pickerStyle(.segmented)
				.labelsHidden()
				if !model.canEdit {
					Label(
						"Only owners and admins can change this agent. You can still edit your own memory.",
						systemImage: "lock")
				}
			}
			if tab == .memory {
				MemoryEditor(session: session, enabled: model.saved.value(at: ["memory", "enabled"])?.bool ?? true)
			} else {
				ForEach(tab.sections) { section in
					Section {
						ForEach(section.fields) { FieldRow(model: model, field: $0) }
					} header: {
						Text(section.title)
					} footer: {
						if let footer = section.footer { Text(footer) }
					}
					.disabled(!model.canEdit || model.isSaving)
				}
				SaveSection(model: model)
			}
		}
		.formStyle(.grouped)
	}
}

private struct SaveSection: View {
	@Bindable var model: AgentSettingsModel

	var body: some View {
		Section {
			if let error = model.saveError {
				Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.red)
			}
			if !model.problems.isEmpty {
				Label("Fix the fields marked above to save.", systemImage: "exclamationmark.circle").foregroundStyle(.red)
			}
			HStack {
				Button("Save") { Task { await model.save() } }
					.disabled(!model.canSave)
				Button("Discard", role: .destructive) { model.discard() }
					.disabled(!model.isDirty || model.isSaving)
				Spacer()
				if model.isSaving {
					ProgressView()
				} else if let version = model.versionNumber {
					Text("Version \(version)").foregroundStyle(.secondary)
				}
			}
		}
	}
}

/// One definition field, edited the way the schema and layout say.
private struct FieldRow: View {
	@Bindable var model: AgentSettingsModel
	let field: SettingsField

	var body: some View {
		VStack(alignment: .leading, spacing: 4) {
			control
			if let hint { Text(hint).font(.caption).foregroundStyle(.secondary) }
			if let problem = model.problem(field) { Text(problem).font(.caption).foregroundStyle(.red) }
		}
	}

	private var hint: String? {
		guard field.path == ["model", "fallbackId"] else { return field.hint }
		let sent = model.sentEffort(modelID: model.value(field)?.string)
		return [field.hint, "Reasoning effort sent: \(Effort.label(sent))."].compactMap(\.self).joined(separator: " ")
	}

	@ViewBuilder private var control: some View {
		switch model.control(for: field) {
		case .schema(.toggle):
			Toggle(field.label, isOn: binding(\.bool, false, JSONValue.bool))
		case .schema(.number(let bounds)):
			NumberRow(field: field, bounds: bounds, value: binding(\.number, 0, JSONValue.number))
		case .schema(.choice(let values)):
			Picker(field.label, selection: binding(\.string, "", JSONValue.string)) {
				ForEach(values, id: \.self) { Text(field.options[$0] ?? $0).tag($0) }
			}
		case .schema(.text):
			if field.multiline {
				Text(field.label)
				TextField(field.label, text: binding(\.string, "", JSONValue.string), axis: .vertical)
					.labelsHidden()
					.lineLimit(3...12)
			} else {
				LabeledContent(field.label) {
					TextField(field.label, text: binding(\.string, "", JSONValue.string))
						.labelsHidden()
						.multilineTextAlignment(.trailing)
				}
			}
		case .schema(.list(let rules)):
			ListRows(model: model, field: field, rules: rules)
		case .catalog(let kind):
			CatalogPicker(model: model, field: field, kind: kind)
		case .speaker:
			Picker(field.label, selection: binding(\.string, "", JSONValue.string)) {
				let current = model.value(field)?.string ?? ""
				ForEach(model.speakers.contains(current) ? model.speakers : [current] + model.speakers, id: \.self) {
					Text($0.prefix(1).uppercased() + $0.dropFirst()).tag($0)
				}
			}
		case .effort:
			EffortRow(model: model, field: field)
		case .schema(.unsupported), .readOnly:
			LabeledContent(field.label) {
				Text(model.value(field)?.jsonString ?? "Not set").textSelection(.enabled)
			}
		}
	}

	private func binding<T>(_ read: KeyPath<JSONValue, T?>, _ empty: T, _ write: @escaping (T) -> JSONValue) -> Binding<T> {
		Binding(
			get: { model.value(field)?[keyPath: read] ?? empty },
			set: { model.set(write($0), for: field) }
		)
	}
}

/// A number typed or stepped within the schema's bounds, shown in the layout's unit.
private struct NumberRow: View {
	let field: SettingsField
	let bounds: NumberBounds
	@Binding var value: Double

	var body: some View {
		let range = bounds.stepperRange
		let shown = Binding(
			get: { value / field.scale },
			set: { value = bounds.integer ? ($0 * field.scale).rounded() : $0 * field.scale }
		)
		LabeledContent(field.label) {
			HStack {
				TextField(field.label, value: shown, format: .number)
					.labelsHidden()
					.multilineTextAlignment(.trailing)
				Stepper(
					field.label, value: shown, in: (range.lowerBound / field.scale)...(range.upperBound / field.scale),
					step: field.step
				)
				.labelsHidden()
			}
		}
	}
}

/// A model from the live catalog, each with its price. A saved model the catalog no longer offers stays
/// selectable and says so.
private struct CatalogPicker: View {
	@Bindable var model: AgentSettingsModel
	let field: SettingsField
	let kind: CatalogKind

	var body: some View {
		let current = model.value(field)?.string ?? ""
		let models = model.models(kind)
		Picker(
			field.label,
			selection: Binding(get: { current }, set: { model.set(.string($0), for: field) })
		) {
			if !models.contains(where: { $0.id == current }) {
				Text("\(current) (not offered)").tag(current)
			}
			ForEach(models) { option in
				VStack(alignment: .leading) {
					Text(option.label)
					Text(kind == .chat ? Price.chat(option) : Price.voice(option))
						.font(.caption)
						.foregroundStyle(.secondary)
				}
				.tag(option.id)
			}
		}
		#if os(iOS)
			.pickerStyle(.navigationLink)
		#endif
		if let chosen = models.first(where: { $0.id == current }) {
			Text(kind == .chat ? Price.chat(chosen) : Price.voice(chosen))
				.font(.caption)
				.foregroundStyle(.secondary)
		}
	}
}

/// The effort the chat model is actually sent: a picker over the model's efforts, or "provider default"
/// when it takes none hare can set (L1).
private struct EffortRow: View {
	@Bindable var model: AgentSettingsModel
	let field: SettingsField

	var body: some View {
		let modelID = model.draft.value(at: ["model", "id"])?.string
		let efforts = model.efforts(for: modelID)
		if efforts.isEmpty {
			LabeledContent(field.label, value: Effort.label(Effort.providerDefault))
		} else {
			Picker(
				field.label,
				selection: Binding(
					get: { model.sentEffort(modelID: modelID) },
					set: { model.set(.string($0), for: field) })
			) {
				ForEach(efforts, id: \.self) { Text(Effort.label($0)).tag($0) }
			}
			if model.value(field)?.string == Effort.providerDefault {
				Text("Hare sends the model's lowest level unless you pick another.")
					.font(.caption)
					.foregroundStyle(.secondary)
			}
		}
	}
}

/// An array of objects with string properties (MCP servers): one row per item, a field per property.
private struct ListRows: View {
	@Bindable var model: AgentSettingsModel
	let field: SettingsField
	let rules: ListRules

	var body: some View {
		let items = model.value(field)?.array ?? []
		ForEach(items.indices, id: \.self) { index in
			HStack {
				VStack {
					ForEach(rules.keys, id: \.self) { key in
						TextField(key.capitalized, text: binding(index, key))
							.autocorrectionDisabled()
						#if os(iOS)
							.textInputAutocapitalization(.never)
						#endif
					}
				}
				Button("Remove", systemImage: "minus.circle", role: .destructive) {
					var items = items
					items.remove(at: index)
					model.set(.array(items), for: field)
				}
				.labelStyle(.iconOnly)
			}
		}
		if items.isEmpty {
			Text("No servers yet.").foregroundStyle(.secondary)
		}
		Button("Add Server", systemImage: "plus") {
			model.set(.array(items + [.object(Dictionary(uniqueKeysWithValues: rules.keys.map { ($0, "") }))]), for: field)
		}
		.disabled(rules.maxItems.map { items.count >= $0 } ?? false)
	}

	private func binding(_ index: Int, _ key: String) -> Binding<String> {
		Binding(
			get: { model.value(field)?.array?[safe: index]?[key]?.string ?? "" },
			set: { text in
				guard var items = model.value(field)?.array, items.indices.contains(index) else { return }
				items[index][key] = .string(text)
				model.set(.array(items), for: field)
			}
		)
	}
}

/// The member's own memory with this agent, through the agent's `getMemory`/`setMemory` callables.
private struct MemoryEditor: View {
	let session: ChatSession?
	let enabled: Bool
	@State private var text: String?
	@State private var draft = ""
	@State private var error: String?
	@State private var isSaving = false

	var body: some View {
		Section {
			if !enabled {
				Text("Memory is off for this agent.").foregroundStyle(.secondary)
			} else if let text {
				TextField("Memory", text: $draft, prompt: Text("Nothing yet."), axis: .vertical)
					.lineLimit(6...20)
				Button("Save Memory") {
					Task {
						isSaving = true
						defer { isSaving = false }
						do {
							let saved = try await session?.call("setMemory", [.string(draft)])
							self.text = saved?.string ?? draft
							error = nil
						} catch {
							self.error = error.localizedDescription
						}
					}
				}
				.disabled(draft == text || isSaving)
			} else if error == nil {
				ProgressView()
			}
			if let error {
				Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.red)
			}
		} header: {
			Text("Memory")
		} footer: {
			Text("What this agent keeps about you across conversations. Only you see it. Edits reach the agent with your next message.")
		}
		.task(id: enabled) {
			guard enabled, text == nil else { return }
			do {
				guard let session else { throw ChatError.notConnected }
				let memory = try await session.call("getMemory").string ?? ""
				text = memory
				draft = memory
			} catch {
				self.error = error.localizedDescription
			}
		}
	}
}

extension Array {
	fileprivate subscript(safe index: Int) -> Element? {
		indices.contains(index) ? self[index] : nil
	}
}
