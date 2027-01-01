import JSONRenderCore
import JSONRenderSwiftUI
import SwiftUI

/// Swift 5 language mode: json-render's render context isn't `Sendable`, and its renderers run on the main
/// actor that SwiftUI views assume.
///
/// The hare catalog for the settings spec (J1), mapped to stock SwiftUI controls: `Form`, `Section`, `Toggle`,
/// `Stepper`, `Picker`, `TextField` (vertical axis when multiline) and a list editor. A type the app doesn't
/// know renders as a read-only row, so a newer server layout never breaks an older app.
public enum HareSettingsCatalog {
	public typealias Context = ComponentRenderContext<AnyView>
	typealias Value = JSONRenderCore.JSONValue

	/// The types this app renders natively; anything else falls back to a read-only row.
	public static let types = ["Form", "Page", "Section", "Toggle", "Stepper", "Picker", "TextField", "ListEditor", "Notice", "Disclosure"]

	public static func registry() -> RendererRegistry<AnyView> {
		let registry = RendererRegistry<AnyView>(fallback: ComponentDefinition { AnyView(UnknownRow(ctx: $0)) })
		registry.register("Form", ComponentDefinition { AnyView(FormRoot(ctx: $0)) })
		registry.register("Page", ComponentDefinition { ctx in AnyView(ForEach(ctx.identifiedChildren) { $0.content }) })
		registry.register("Section", ComponentDefinition { AnyView(SectionView(ctx: $0)) })
		registry.register("Toggle", ComponentDefinition { AnyView(ToggleRow(ctx: $0)) })
		registry.register("Stepper", ComponentDefinition { AnyView(StepperRow(ctx: $0)) })
		registry.register("Picker", ComponentDefinition { AnyView(PickerRow(ctx: $0)) })
		registry.register("TextField", ComponentDefinition { AnyView(TextRow(ctx: $0)) })
		registry.register("ListEditor", ComponentDefinition { AnyView(ListEditorRow(ctx: $0)) })
		registry.register("Disclosure", ComponentDefinition { AnyView(DisclosureView(ctx: $0)) })
		registry.register("Notice", ComponentDefinition { AnyView(NoticeRow(ctx: $0)) })
		return registry
	}
}

private typealias Value = JSONRenderCore.JSONValue
private typealias Context = HareSettingsCatalog.Context

extension ComponentRenderContext {
	fileprivate func string(_ name: String) -> String? { prop(name)?.stringValue }
	fileprivate var label: String { string("label") ?? element.type }
	fileprivate var hint: String? { string("hint") }
	fileprivate var isDisabled: Bool { prop("disabled")?.boolValue ?? false }

	/// The value the field's `$bindState` points at.
	fileprivate var boundValue: Value? {
		if let path = binding("value") { return stateValue(at: path) }
		return prop("value")
	}

	fileprivate func bound<T>(_ read: @escaping (Value?) -> T, _ write: @escaping (T) -> Value) -> Binding<T> {
		let path = binding("value")
		let ctx = self
		return Binding(
			get: { read(path.flatMap { ctx.stateValue(at: $0) } ?? ctx.prop("value")) },
			set: { if let path { ctx.setState(at: path, to: write($0)) } }
		)
	}
}

/// The field's hint under its control, as the settings form has always shown it.
private struct Hinted<Content: View>: View {
	let hint: String?
	@ViewBuilder let content: Content

	var body: some View {
		VStack(alignment: .leading) {
			content
			if let hint {
				Text(hint).font(.caption).foregroundStyle(.secondary)
			}
		}
	}
}

/// The root: a segmented picker of the spec's pages over a grouped `Form`.
private struct FormRoot: View {
	let ctx: Context
	@Environment(\.settingsFooter) private var footer
	@State private var page: String?
	@State private var initialModelID: String?
	@State private var offeredForModel: String?
	@State private var appliedRecommendationsCount = 0

	private var pages: [(id: String, title: String)] {
		(ctx.prop("pages")?.arrayValue ?? []).compactMap { item in
			guard let id = item.objectValue?["id"]?.stringValue else { return nil }
			return (id, item.objectValue?["title"]?.stringValue ?? id)
		}
	}

	private var currentModelID: String? {
		ctx.stateValue(at: "/definition/model/id")?.stringValue
	}

	private var pendingOffer: (modelID: String, label: String, rec: [String: Value])? {
		guard let modelID = offeredForModel,
			modelID == currentModelID,
			let rec = ctx.prop("recommendationsByModel")?.objectValue?[modelID]?.objectValue,
			hasRecommendationDiff(rec)
		else { return nil }
		let label = ctx.prop("modelStatsByModel")?.objectValue?[modelID]?.objectValue?["label"]?.stringValue ?? modelID
		return (modelID, label, rec)
	}

	private func hasRecommendationDiff(_ rec: [String: Value]) -> Bool {
		let checks: [(path: String, recommended: Value?)] = [
			("/definition/memory/maxTokens", rec["memory"]?.objectValue?["maxTokens"]?.objectValue?["recommended"]),
			("/definition/session/compactAfterTokens", rec["session"]?.objectValue?["compactAfterTokens"]?.objectValue?["recommended"]),
			("/definition/session/keepRecentTokens", rec["session"]?.objectValue?["keepRecentTokens"]?.objectValue?["recommended"]),
			("/definition/session/overflowGuardTokens", rec["session"]?.objectValue?["overflowGuardTokens"]?.objectValue?["recommended"]),
			("/definition/model/sampling/maxOutputTokens", rec["model"]?.objectValue?["sampling"]?.objectValue?["maxOutputTokens"]?.objectValue?["recommended"]),
			("/definition/model/sampling/temperature", rec["model"]?.objectValue?["sampling"]?.objectValue?["temperature"]?.objectValue?["recommended"]),
			("/definition/model/reasoningEffort", rec["model"]?.objectValue?["reasoningEffort"]?.objectValue?["recommended"]),
		]
		return checks.contains { path, recommended in
			guard let recommended else { return false }
			return ctx.stateValue(at: path) != recommended
		}
	}

	private func applyRecommendations(_ rec: [String: Value]) {
		let updates: [(String, Value?)] = [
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
			ctx.setState(at: path, to: value)
		}
		appliedRecommendationsCount += 1
		offeredForModel = nil
	}

	var body: some View {
		let pages = pages
		let pageIDs = Set(pages.map(\.id))
		let selected = page ?? pages.first?.id
		Form {
			if pages.count > 1 {
				Picker("Section", selection: Binding(get: { selected ?? "" }, set: { page = $0 })) {
					ForEach(pages, id: \.id) { Text($0.title).tag($0.id) }
				}
				.pickerStyle(.segmented)
				.labelsHidden()
			}
			if let offer = pendingOffer {
				Section {
					VStack(alignment: .leading, spacing: 8) {
						Text("Apply recommended memory, compaction, and sampling settings for \(offer.label)?")
							.font(.subheadline)
						HStack {
							Button("Apply recommendations") {
								applyRecommendations(offer.rec)
							}
							.buttonStyle(.borderedProminent)
							Button("Dismiss") {
								offeredForModel = nil
							}
							.buttonStyle(.bordered)
						}
					}
				}
			}
			ForEach(ctx.identifiedChildren) { child in
				// Pages show one at a time; anything else (a notice) always shows.
				if !pageIDs.contains(child.id) || child.id == selected {
					child.content
				}
			}
			footer
		}
		.formStyle(.grouped)
		.sensoryFeedback(.selection, trigger: selected)
		.sensoryFeedback(.success, trigger: appliedRecommendationsCount)
		.onAppear {
			if initialModelID == nil { initialModelID = currentModelID }
		}
		.onChange(of: currentModelID) { _, next in
			guard let next, next != initialModelID else { return }
			offeredForModel = next
		}
	}
}

private struct SectionView: View {
	let ctx: Context

	var body: some View {
		Section {
			ForEach(ctx.identifiedChildren) { $0.content }
		} header: {
			if let title = ctx.string("title") { Text(title) }
		} footer: {
			if let footer = ctx.string("footer") { FooterText(text: footer) }
		}
	}
}

/// A section's footer. A long one starts at three lines, so it doesn't push the next settings off screen.
private struct FooterText: View {
	let text: String
	@State private var isExpanded = false

	var body: some View {
		let isCut = text.count > 200 && !isExpanded
		VStack(alignment: .leading) {
			Text(text)
				.lineLimit(isCut ? 3 : nil)
			if isCut {
				Button("Show More") { isExpanded = true }
					.buttonStyle(.borderless)
					.font(.footnote)
			}
		}
	}
}

/// Advanced settings, closed until asked for. `SettingsArrangement` in HareKit adds these; the server's own
/// spec has none.
private struct DisclosureView: View {
	let ctx: Context
	@Environment(\.accessibilityReduceMotion) private var reduceMotion
	@State private var isExpanded = false

	var body: some View {
		let title = ctx.string("title") ?? ""
		DisclosureGroup(isExpanded: $isExpanded) {
			ForEach(ctx.identifiedChildren) { $0.content }
			if let footer = ctx.string("footer") {
				Text(footer)
					.font(.footnote)
					.foregroundStyle(.secondary)
			}
		} label: {
			Text(title)
				.accessibilityIdentifier("settings.disclosure.\(title)")
				.accessibilityValue(isExpanded ? "Expanded" : "Collapsed")
				.accessibilityHint("Toggles \(title) settings")
		}
		.animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: isExpanded)
	}
}

private struct ToggleRow: View {
	let ctx: Context

	var body: some View {
		Toggle(isOn: ctx.bound({ $0?.boolValue ?? false }, { .bool($0) })) {
			Text(ctx.label)
			if let hint = ctx.hint { Text(hint) }
		}
		.disabled(ctx.isDisabled)
	}
}

private struct StepperRow: View {
	let ctx: Context

	private var recommendationText: String? {
		guard let recProp = ctx.prop("recommended") else { return nil }
		let scale = ctx.prop("scale")?.doubleValue ?? 1
		let minVal = ctx.prop("min")?.doubleValue.map { ($0 / scale).formatted() }
		let maxVal = ctx.prop("max")?.doubleValue.map { ($0 / scale).formatted() }
		let recStr: String
		if let num = recProp.doubleValue {
			recStr = (num / scale).formatted()
		} else {
			recStr = "provider default"
		}
		if let minVal, let maxVal {
			return "Recommended: \(recStr) (range \(minVal)–\(maxVal))."
		}
		return "Recommended: \(recStr)."
	}

	var body: some View {
		let scale = ctx.prop("scale")?.doubleValue ?? 1
		let step = ctx.prop("step")?.doubleValue ?? 1
		let integer = ctx.prop("integer")?.boolValue ?? false
		let lower = ctx.prop("min")?.doubleValue.map { $0 / scale } ?? -Double.greatestFiniteMagnitude
		let upper = ctx.prop("max")?.doubleValue.map { $0 / scale } ?? Double.greatestFiniteMagnitude
		let value = ctx.bound(
			{ ($0?.doubleValue ?? 0) / scale },
			{ shown in
				let stored = shown * scale
				return .number(integer ? stored.rounded() : stored)
			}
		)
		let combinedHint = [ctx.hint, recommendationText].compactMap(\.self).joined(separator: " ").nilIfEmpty
		let warning = ctx.string("warning")
			?? (ctx.prop("max")?.doubleValue != nil && value.wrappedValue > upper
				? "Exceeds recommended maximum (\((upper).formatted()))."
				: nil)
		VStack(alignment: .leading, spacing: 4) {
			Hinted(hint: combinedHint) {
				Stepper(value: value, in: lower...upper, step: step) {
					LabeledContent(ctx.label, value: value.wrappedValue.formatted())
				}
			}
			if let warning {
				Label(warning, systemImage: "exclamationmark.triangle")
					.font(.caption)
					.foregroundStyle(.orange)
					.accessibilityLabel("Warning: \(warning)")
			}
		}
		.disabled(ctx.isDisabled)
	}
}

private struct PickerRow: View {
	let ctx: Context

	private struct Option: Identifiable {
		let value: String
		let label: String
		let detail: String?
		var id: String { value }
	}

	private func options(_ list: Value?) -> [Option] {
		(list?.arrayValue ?? []).compactMap { item in
			let object = item.objectValue
			guard let value = object?["value"]?.stringValue else { return nil }
			return Option(
				value: value, label: object?["label"]?.stringValue ?? value, detail: object?["detail"]?.stringValue)
		}
	}

	/// The list for the current value of the field this one depends on (efforts for the chat model, speakers for the
	/// voice model); nil when it depends on none, or that value has no list.
	private var dependentOptions: [Option]? {
		guard let by = ctx.prop("optionsBy")?.objectValue, let path = by["path"]?.stringValue,
			let key = ctx.stateValue(at: path)?.stringValue, let list = by["options"]?.objectValue?[key]
		else { return nil }
		return options(list)
	}

	var body: some View {
		let selection = Binding(
			get: { ctx.boundValue?.stringValue ?? "" },
			set: { choose($0) })
		let currentOptions = dependentOptions ?? options(ctx.prop("options"))
		let selectedDetail = currentOptions.first(where: { $0.value == selection.wrappedValue })?.detail
		let sent = ctx.string("sentValue").map { "Sent: \($0)" }
		let recommended = ctx.string("recommended").map { "Recommended: \($0)." }
		let isEmptyDependent = dependentOptions?.isEmpty == true
		let disabledHint = isEmptyDependent ? "Not supported by the selected model." : nil
		let hint = [selectedDetail, ctx.hint, recommended, sent, disabledHint].compactMap(\.self).joined(separator: " ").nilIfEmpty
		if dependentOptions == nil, ctx.prop("textWhenUnlisted")?.boolValue == true {
			Hinted(hint: hint) {
				TextField(ctx.label, text: selection)
					.verbatimEntry(true, isURL: false)
					.accessibilityIdentifier("settings.\(ctx.key)")
			}
			.disabled(ctx.isDisabled)
		} else if ctx.prop("searchable")?.boolValue == true {
			Hinted(hint: hint) {
				SearchableRow(
					label: ctx.label, key: ctx.key, selection: selection,
					options: currentOptions.map { ($0.value, $0.label) })
			}
			.disabled(ctx.isDisabled)
		} else if ctx.prop("customColor")?.boolValue == true {
			Hinted(hint: hint) { picker(selection, options: currentOptions) }
				.disabled(ctx.isDisabled)
			if !ctx.isDisabled {
				ColorPicker("Custom \(ctx.label.lowercased())", selection: hexColor(selection), supportsOpacity: false)
					.accessibilityIdentifier("settings.\(ctx.key).color")
			}
		} else if let custom = CustomEntry(ctx.prop("custom")) {
			// Every provider's models make a long list: it gets a screen of its own rather than a menu.
			Hinted(hint: hint) {
				picker(selection, options: currentOptions).listPickerStyle()
					.accessibilityIdentifier("settings.\(ctx.key)")
			}
			.disabled(ctx.isDisabled)
			if !ctx.isDisabled {
				CustomEntryRow(entry: custom, key: ctx.key, choose: choose)
			}
		} else {
			Hinted(hint: hint) { picker(selection, options: currentOptions) }
				.disabled(ctx.isDisabled || isEmptyDependent)
		}
	}

	private func picker(_ selection: Binding<String>, options baseOptions: [Option]) -> some View {
		var shown = baseOptions
		let current = selection.wrappedValue
		if !current.isEmpty, !shown.contains(where: { $0.value == current }) {
			shown.append(Option(value: current, label: current, detail: nil))
		}
		return Picker(selection: selection) {
			ForEach(shown) { option in
				(Text(option.label) + Text(option.detail.map { " · \($0)" } ?? "").foregroundStyle(.secondary))
					.tag(option.value)
			}
		} label: {
			Text(ctx.label)
		} currentValueLabel: {
			// The line below the row has the choice's details.
			Text(shown.first { $0.value == current }?.label ?? "")
		}
	}

	/// The choice as a colour, for the system's colour picker; a named choice shows as gray until one is picked.
	private func hexColor(_ selection: Binding<String>) -> Binding<Color> {
		Binding(
			get: {
				let hex = selection.wrappedValue
				guard hex.hasPrefix("#"), let value = UInt32(hex.dropFirst(), radix: 16) else { return .gray }
				return Color(
					.sRGB, red: Double(value >> 16 & 0xff) / 255, green: Double(value >> 8 & 0xff) / 255,
					blue: Double(value & 0xff) / 255)
			},
			set: { color in
				let resolved = color.resolve(in: EnvironmentValues())
				let channels = [resolved.red, resolved.green, resolved.blue].map { Int((min(1, max(0, $0)) * 255).rounded()) }
				choose(String(format: "#%02x%02x%02x", channels[0], channels[1], channels[2]))
			})
	}

	/// Writes the choice and, when the field it `resets` holds a value the choice does not take, that field's first one.
	private func choose(_ value: String) {
		guard let path = ctx.binding("value") else { return }
		ctx.setState(at: path, to: .string(value))
		guard let resets = ctx.prop("resets")?.objectValue, let target = resets["path"]?.stringValue,
			let allowed = resets["options"]?.objectValue?[value]?.arrayValue?.compactMap(\.stringValue),
			let first = allowed.first, !allowed.contains(ctx.stateValue(at: target)?.stringValue ?? "")
		else { return }
		ctx.setState(at: target, to: .string(first))
	}
}

/// A choice from a long list: a row showing the current one, opening a sheet with a search field.
private struct SearchableRow: View {
	let label: String
	let key: String
	@Binding var selection: String
	let options: [(value: String, label: String)]
	@State private var isChoosing = false

	var body: some View {
		Button {
			isChoosing = true
		} label: {
			LabeledContent(label) {
				Text(options.first { $0.value == selection }?.label ?? selection)
			}
		}
		.tint(.primary)
		.accessibilityIdentifier("settings.\(key)")
		.sheet(isPresented: $isChoosing) {
			SearchableList(title: label, selection: $selection, options: options)
		}
	}
}

private struct SearchableList: View {
	let title: String
	@Binding var selection: String
	let options: [(value: String, label: String)]
	@State private var search = ""
	@Environment(\.dismiss) private var dismiss

	var body: some View {
		NavigationStack {
			List(options.filter { search.isEmpty || $0.label.localizedStandardContains(search) }, id: \.value) { option in
				Button {
					selection = option.value
					dismiss()
				} label: {
					HStack {
						Text(option.label)
						Spacer()
						if option.value == selection {
							Image(systemName: "checkmark").foregroundStyle(.tint)
						}
					}
					.contentShape(.rect)
				}
				.buttonStyle(.plain)
				.accessibilityAddTraits(option.value == selection ? .isSelected : [])
			}
			.searchable(text: $search)
			.navigationTitle(title)
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					Button("Cancel") { dismiss() }
				}
			}
		}
		#if os(macOS)
			.frame(minWidth: 320, minHeight: 420)
		#endif
	}
}

/// What a picker that also takes a value it does not list says about typing one.
private struct CustomEntry {
	let label: String
	let placeholder: String
	let hint: String?

	init?(_ prop: Value?) {
		guard let object = prop?.objectValue, let label = object["label"]?.stringValue else { return nil }
		self.label = label
		placeholder = object["placeholder"]?.stringValue ?? label
		hint = object["hint"]?.stringValue
	}
}

/// The row under a picker that asks for a value the picker does not list.
private struct CustomEntryRow: View {
	let entry: CustomEntry
	let key: String
	let choose: (String) -> Void
	@State private var isAsking = false
	@State private var draft = ""

	var body: some View {
		Button("\(entry.label)…", systemImage: "square.and.pencil") {
			draft = ""
			isAsking = true
		}
		.accessibilityIdentifier("settings.\(key).custom")
		.alert(entry.label, isPresented: $isAsking) {
			TextField(entry.placeholder, text: $draft)
				.verbatimEntry(true, isURL: false)
			Button("Cancel", role: .cancel) {}
			Button("Use") {
				let value = draft.trimmingCharacters(in: .whitespacesAndNewlines)
				if !value.isEmpty { choose(value) }
			}
		} message: {
			if let hint = entry.hint { Text(hint) }
		}
	}
}

private struct TextRow: View {
	let ctx: Context

	var body: some View {
		let text = ctx.bound({ $0?.stringValue ?? "" }, { .string($0) })
		Hinted(hint: ctx.hint) {
			if ctx.prop("multiline")?.boolValue == true {
				TextField(ctx.label, text: text, axis: .vertical)
					.lineLimit(3...12)
			} else {
				TextField(ctx.label, text: text)
			}
		}
		.disabled(ctx.isDisabled)
	}
}

/// An array of strings (key terms) or objects (MCP servers): one row per item, add and delete.
private struct ListEditorRow: View {
	let ctx: Context

	/// A list of plain strings rather than a list of objects with `itemFields`.
	private var isStringList: Bool { ctx.string("itemKind") == "string" }

	private struct ItemField: Identifiable {
		let key: String
		let label: String
		let kind: String
		let options: [String]
		var id: String { key }
	}

	private var fields: [ItemField] {
		(ctx.prop("itemFields")?.arrayValue ?? []).compactMap { item in
			let object = item.objectValue
			guard let key = object?["key"]?.stringValue else { return nil }
			return ItemField(
				key: key, label: object?["label"]?.stringValue ?? key, kind: object?["kind"]?.stringValue ?? "text",
				options: object?["options"]?.arrayValue?.compactMap(\.stringValue) ?? [])
		}
	}

	var body: some View {
		let items = ctx.bound({ $0?.arrayValue ?? [] }, { .array($0) })
		let maxItems = ctx.prop("maxItems")?.intValue
		let fields = fields
		ForEach(items.wrappedValue.indices, id: \.self) { index in
			VStack(alignment: .leading) {
				if isStringList {
					stringItemControl(index: index, items: items)
				} else {
					ForEach(fields) { field in
						itemControl(field, index: index, items: items)
							.accessibilityIdentifier("settings.\(ctx.key).\(index).\(field.key)")
					}
					if ctx.prop("supportsMilestones")?.boolValue == true {
						milestonesControl(index: index, items: items)
					}
					if ctx.prop("supportsToolsAllowlist")?.boolValue == true {
						toolsAllowlistControl(index: index, items: items)
					}
				}
			}
			.swipeActions {
				Button("Delete", systemImage: "trash", role: .destructive) {
					items.wrappedValue.remove(at: index)
				}
				.accessibilityLabel("Delete \(ctx.label.singular) \(index + 1)")
			}
			.contextMenu {
				Button("Delete", systemImage: "trash", role: .destructive) {
					items.wrappedValue.remove(at: index)
				}
				.accessibilityLabel("Delete \(ctx.label.singular) \(index + 1)")
			}
		}
		.disabled(ctx.isDisabled)
		if items.wrappedValue.isEmpty {
			Text("None").foregroundStyle(.secondary)
		}
		if !ctx.isDisabled, maxItems.map({ items.wrappedValue.count < $0 }) ?? true {
			Button("Add \(ctx.label.singular)", systemImage: "plus") {
				if isStringList {
					items.wrappedValue.append(.string(""))
				} else {
					var item: [String: Value] = [:]
					for field in fields {
						switch field.kind {
						case "toggle": item[field.key] = .bool(false)
						case "choice": item[field.key] = field.options.first.map(Value.string) ?? .null
						default: item[field.key] = .string("")
						}
					}
					items.wrappedValue.append(.object(item))
				}
			}
			.accessibilityIdentifier("settings.\(ctx.key).add")
		}
	}

	@ViewBuilder
	private func stringItemControl(index: Int, items: Binding<[Value]>) -> some View {
		let value = Binding<String>(
			get: {
				items.wrappedValue.indices.contains(index)
					? (items.wrappedValue[index].stringValue ?? "") : ""
			},
			set: { newValue in
				guard items.wrappedValue.indices.contains(index) else { return }
				items.wrappedValue[index] = .string(newValue)
			}
		)
		TextField("\(ctx.label.singular) \(index + 1)", text: value)
	}

	@ViewBuilder
	private func itemControl(_ field: ItemField, index: Int, items: Binding<[Value]>) -> some View {
		let value = Binding<Value?>(
			get: { items.wrappedValue.indices.contains(index) ? items.wrappedValue[index].objectValue?[field.key] : nil },
			set: { newValue in
				guard items.wrappedValue.indices.contains(index) else { return }
				var object = items.wrappedValue[index].objectValue ?? [:]
				object[field.key] = newValue
				items.wrappedValue[index] = .object(object)
			}
		)
		switch field.kind {
		case "toggle":
			Toggle(field.label, isOn: Binding(get: { value.wrappedValue?.boolValue ?? false }, set: { value.wrappedValue = .bool($0) }))
		case "choice":
			Picker(field.label, selection: Binding(get: { value.wrappedValue?.stringValue ?? "" }, set: { value.wrappedValue = .string($0) })) {
				ForEach(field.options, id: \.self) { Text($0).tag($0) }
			}
		default:
			TextField(field.label, text: Binding(get: { value.wrappedValue?.stringValue ?? "" }, set: { value.wrappedValue = .string($0) }))
				.verbatimEntry(["name", "label", "url"].contains(field.key), isURL: field.key == "url")
		}
	}

	@ViewBuilder
	private func milestonesControl(index: Int, items: Binding<[Value]>) -> some View {
		let namesBinding = Binding<String>(
			get: {
				guard items.wrappedValue.indices.contains(index),
					let names = items.wrappedValue[index].objectValue?["milestones"]?.objectValue?["names"]?.arrayValue
				else { return "" }
				return names.compactMap(\.stringValue).joined(separator: ", ")
			},
			set: { raw in
				guard items.wrappedValue.indices.contains(index) else { return }
				var object = items.wrappedValue[index].objectValue ?? [:]
				let parsed = raw
					.split(separator: ",")
					.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
					.filter { !$0.isEmpty }
				if parsed.isEmpty {
					object.removeValue(forKey: "milestones")
				} else {
					var milestones = object["milestones"]?.objectValue ?? [:]
					milestones["names"] = .array(parsed.map(Value.string))
					if milestones["mode"] == nil { milestones["mode"] = .string("narrate") }
					object["milestones"] = .object(milestones)
				}
				items.wrappedValue[index] = .object(object)
			}
		)
		let modeBinding = Binding<String>(
			get: {
				guard items.wrappedValue.indices.contains(index) else { return "narrate" }
				return items.wrappedValue[index].objectValue?["milestones"]?.objectValue?["mode"]?.stringValue ?? "narrate"
			},
			set: { newMode in
				guard items.wrappedValue.indices.contains(index) else { return }
				var object = items.wrappedValue[index].objectValue ?? [:]
				var milestones = object["milestones"]?.objectValue ?? ["names": .array([])]
				milestones["mode"] = .string(newMode)
				object["milestones"] = .object(milestones)
				items.wrappedValue[index] = .object(object)
			}
		)
		TextField("Milestone names (comma-separated)", text: namesBinding)
			.verbatimEntry(true, isURL: false)
		Picker("Milestone mode", selection: modeBinding) {
			Text("Narrate").tag("narrate")
			Text("React").tag("react")
		}
	}

	@ViewBuilder
	private func toolsAllowlistControl(index: Int, items: Binding<[Value]>) -> some View {
		let binding = Binding<String>(
			get: {
				guard items.wrappedValue.indices.contains(index),
					let list = items.wrappedValue[index].objectValue?["toolsAllowlist"]?.arrayValue
				else { return "" }
				return list.compactMap(\.stringValue).joined(separator: ", ")
			},
			set: { raw in
				guard items.wrappedValue.indices.contains(index) else { return }
				var object = items.wrappedValue[index].objectValue ?? [:]
				let parsed = raw
					.split(separator: ",")
					.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
					.filter { !$0.isEmpty }
				object["toolsAllowlist"] = .array(parsed.map(Value.string))
				items.wrappedValue[index] = .object(object)
			}
		)
		TextField("Tools allowlist (comma-separated)", text: binding)
			.verbatimEntry(true, isURL: false)
	}
}

private struct NoticeRow: View {
	let ctx: Context

	var body: some View {
		let text = ctx.string("text") ?? ""
		let isWarning = ctx.string("tone") == "warning"
		Label(text, systemImage: isWarning ? "exclamationmark.triangle" : "info.circle")
			.foregroundStyle(isWarning ? AnyShapeStyle(.orange) : AnyShapeStyle(.secondary))
			.accessibilityLabel(isWarning ? "Warning: \(text)" : text)
	}
}

/// A component this app version doesn't know: shown, never dropped, and not editable here.
private struct UnknownRow: View {
	let ctx: Context

	var body: some View {
		LabeledContent(ctx.label) {
			Text("Update app to edit")
		}
		.foregroundStyle(.secondary)
	}
}

extension View {
	/// A picker whose options open as a pushed list; macOS has no such style and keeps its menu.
	@ViewBuilder
	fileprivate func listPickerStyle() -> some View {
		#if os(iOS)
			pickerStyle(.navigationLink)
		#else
			self
		#endif
	}

	/// Names, block labels and URLs are lowercase identifiers: the keyboard must not capitalize or correct them.
	@ViewBuilder
	fileprivate func verbatimEntry(_ isVerbatim: Bool, isURL: Bool) -> some View {
		#if os(iOS)
			autocorrectionDisabled(isVerbatim)
				.textInputAutocapitalization(isVerbatim ? .never : nil)
				.keyboardType(isURL ? .URL : .default)
		#else
			autocorrectionDisabled(isVerbatim)
		#endif
	}
}

extension String {
	fileprivate var nilIfEmpty: String? { isEmpty ? nil : self }
	/// "Servers" → "Server", for the list editor's Add button.
	fileprivate var singular: String { hasSuffix("s") ? String(dropLast()) : self }
}

/// Renders a loaded settings spec with `HareSettingsCatalog`.
public struct SettingsSpecForm: View {
	@ObservedObject var model: JSONRenderModel
	private let footer: AnyView

	/// `footer` is the host's own sections, shown at the bottom of every page of the form.
	public init(model: JSONRenderModel, @ViewBuilder footer: () -> some View = { EmptyView() }) {
		self.model = model
		self.footer = AnyView(footer())
	}

	public var body: some View {
		if let tree = model.tree() {
			tree.content
				.environment(\.settingsFooter, footer)
		}
	}
}

extension EnvironmentValues {
	@Entry fileprivate var settingsFooter: AnyView?
}
