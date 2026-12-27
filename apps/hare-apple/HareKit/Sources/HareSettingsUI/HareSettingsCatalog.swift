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
	public static let types = ["Form", "Page", "Section", "Toggle", "Stepper", "Picker", "TextField", "ListEditor", "Notice"]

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
	/// The consequence the server wants read before a switch is flipped.
	fileprivate var helper: String? { string("helper") }
	/// The control the server picked for this field's kind; the app renders that, and nothing else.
	fileprivate var control: String? { string("control") }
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

/// The field's hint and helper under its control, as the settings form has always shown them.
private struct Hinted<Content: View>: View {
	let hint: String?
	let helper: String?
	@ViewBuilder let content: Content

	init(hint: String?, helper: String? = nil, @ViewBuilder content: () -> Content) {
		self.hint = hint
		self.helper = helper
		self.content = content()
	}

	var body: some View {
		VStack(alignment: .leading) {
			content
			if let hint {
				Text(hint).font(.caption).foregroundStyle(.secondary)
			}
			if let helper {
				Text(helper).font(.caption)
			}
		}
	}
}

/// The root: a segmented picker of the spec's pages over a grouped `Form`.
private struct FormRoot: View {
	let ctx: Context
	@State private var page: String?

	private var pages: [(id: String, title: String)] {
		(ctx.prop("pages")?.arrayValue ?? []).compactMap { item in
			guard let id = item.objectValue?["id"]?.stringValue else { return nil }
			return (id, item.objectValue?["title"]?.stringValue ?? id)
		}
	}

	var body: some View {
		let pages = pages
		let selected = page ?? pages.first?.id
		Form {
			if pages.count > 1 {
				Picker("Section", selection: Binding(get: { selected ?? "" }, set: { page = $0 })) {
					ForEach(pages, id: \.id) { Text($0.title).tag($0.id) }
				}
				.pickerStyle(.segmented)
				.labelsHidden()
			}
			ForEach(ctx.identifiedChildren) { child in
				// Pages show one at a time; anything else (a notice) always shows.
				if !pages.contains(where: { $0.id == child.id }) || child.id == selected {
					child.content
				}
			}
		}
		.formStyle(.grouped)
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
			if let footer = ctx.string("footer") { Text(footer) }
		}
	}
}

private struct ToggleRow: View {
	let ctx: Context

	private struct Mode: Identifiable {
		let value: String
		let label: String
		var id: String { value }
	}

	/// A tool group: the boolean, plus the approval mode it uses while on, as one segmented choice.
	private var composite: (modePath: String, modes: [Mode])? {
		guard ctx.control == "segmented", let object = ctx.prop("composite")?.objectValue,
			let modePath = object["modePath"]?.stringValue
		else { return nil }
		let modes = (object["options"]?.arrayValue ?? []).compactMap { item -> Mode? in
			guard let value = item.objectValue?["value"]?.stringValue else { return nil }
			return Mode(value: value, label: item.objectValue?["label"]?.stringValue ?? value)
		}
		return (modePath, modes)
	}

	var body: some View {
		if let composite, let onPath = ctx.binding("value") {
			let selection = Binding<String>(
				get: {
					let on = ctx.stateValue(at: onPath)?.boolValue ?? false
					return on ? (ctx.stateValue(at: composite.modePath)?.stringValue ?? "") : "off"
				},
				set: { next in
					if next == "off" {
						ctx.setState(at: onPath, to: .bool(false))
					} else {
						ctx.setState(at: onPath, to: .bool(true))
						ctx.setState(at: composite.modePath, to: .string(next))
					}
				}
			)
			Hinted(hint: ctx.hint, helper: ctx.helper) {
				Picker(ctx.label, selection: selection) {
					ForEach(composite.modes) { Text($0.label).tag($0.value) }
				}
				.pickerStyle(.segmented)
			}
			.disabled(ctx.isDisabled)
		} else {
			Toggle(isOn: ctx.bound({ $0?.boolValue ?? false }, { .bool($0) })) {
				Text(ctx.label)
				if let hint = ctx.hint { Text(hint) }
			}
			.disabled(ctx.isDisabled)
		}
	}
}

private struct StepperRow: View {
	let ctx: Context

	private var scale: Double { ctx.prop("scale")?.doubleValue ?? 1 }
	private var step: Double { ctx.prop("step")?.doubleValue ?? 1 }
	private var integer: Bool { ctx.prop("integer")?.boolValue ?? false }
	private var nullable: Bool { ctx.prop("nullable")?.boolValue ?? false }
	private var lower: Double { ctx.prop("min")?.doubleValue.map { $0 / scale } ?? -Double.greatestFiniteMagnitude }
	private var upper: Double { ctx.prop("max")?.doubleValue.map { $0 / scale } ?? Double.greatestFiniteMagnitude }

	private var number: Binding<Double> {
		ctx.bound(
			{ ($0?.doubleValue ?? 0) / scale },
			{ shown in
				let stored = shown * scale
				return .number(integer ? stored.rounded() : stored)
			}
		)
	}

	/// A number the definition leaves blank for the provider's own default.
	private var isUnset: Bool {
		guard let path = ctx.binding("value") else { return false }
		return ctx.stateValue(at: path)?.doubleValue == nil
	}

	private var unset: Binding<Bool> {
		Binding(
			get: { isUnset },
			set: { wantsUnset in
				guard let path = ctx.binding("value") else { return }
				if wantsUnset {
					ctx.setState(at: path, to: .null)
				} else {
					ctx.setState(at: path, to: .number((lower.isFinite ? lower : 0) * scale))
				}
			}
		)
	}

	@ViewBuilder private var numberControl: some View {
		if ctx.control == "slider", ctx.prop("min")?.doubleValue != nil, ctx.prop("max")?.doubleValue != nil {
			VStack(alignment: .leading) {
				LabeledContent(ctx.label, value: number.wrappedValue.formatted())
				Slider(value: number, in: lower...upper, step: step)
			}
		} else {
			Stepper(value: number, in: lower...upper, step: step) {
				LabeledContent(ctx.label, value: number.wrappedValue.formatted())
			}
		}
	}

	var body: some View {
		Hinted(hint: ctx.hint, helper: ctx.helper) {
			if nullable {
				Toggle(ctx.string("placeholder") ?? "Use the default", isOn: unset)
				if !isUnset { numberControl }
			} else {
				numberControl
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

	/// Options that depend on another field (efforts for the chat model, speakers for the voice model).
	private var shown: [Option] {
		if let by = ctx.prop("optionsBy")?.objectValue, let path = by["path"]?.stringValue,
			let key = ctx.stateValue(at: path)?.stringValue, let list = by["options"]?.objectValue?[key]
		{
			return options(list)
		}
		return options(ctx.prop("options"))
	}

	private var picker: some View {
		let selection = ctx.bound({ $0?.stringValue ?? "" }, { .string($0) })
		var shown = shown
		let current = selection.wrappedValue
		if !current.isEmpty, !shown.contains(where: { $0.value == current }) {
			shown.append(Option(value: current, label: current, detail: nil))
		}
		return Picker(ctx.label, selection: selection) {
			ForEach(shown) { option in
				(Text(option.label) + Text(option.detail.map { " · \($0)" } ?? "").foregroundStyle(.secondary))
					.tag(option.value)
			}
		}
	}

	var body: some View {
		let sent = ctx.string("sentValue").map { "Sent: \($0)" }
		return Hinted(hint: [ctx.hint, sent].compactMap(\.self).joined(separator: " ").nilIfEmpty, helper: ctx.helper) {
			// The server's control hint decides the shape: a glanceable segmented control for two or three
			// options, an inline list of choices for a handful, and a pushed list (with each option's price and
			// context) for the live catalog.
			switch ctx.control {
			case "segmented": picker.pickerStyle(.segmented)
			case "radio-cards": picker.pickerStyle(.inline)
			default: picker.pickerStyle(.navigationLink)
			}
		}
		.disabled(ctx.isDisabled)
	}
}

private struct TextRow: View {
	let ctx: Context

	var body: some View {
		let text = ctx.bound({ $0?.stringValue ?? "" }, { .string($0) })
		Hinted(hint: ctx.hint, helper: ctx.helper) {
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

/// An array of objects (MCP servers): one group of fields per item, add and delete.
private struct ListEditorRow: View {
	let ctx: Context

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
				ForEach(fields) { field in
					itemControl(field, index: index, items: items)
				}
			}
			.swipeActions {
				Button("Delete", systemImage: "trash", role: .destructive) {
					items.wrappedValue.remove(at: index)
				}
			}
			.contextMenu {
				Button("Delete", systemImage: "trash", role: .destructive) {
					items.wrappedValue.remove(at: index)
				}
			}
		}
		.disabled(ctx.isDisabled)
		if items.wrappedValue.isEmpty {
			Text("None").foregroundStyle(.secondary)
		}
		if !ctx.isDisabled, maxItems.map({ items.wrappedValue.count < $0 }) ?? true {
			Button("Add \(ctx.label.singular)", systemImage: "plus") {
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
		}
	}
}

private struct NoticeRow: View {
	let ctx: Context

	var body: some View {
		Section {
			Label(ctx.string("text") ?? "", systemImage: ctx.string("tone") == "warning" ? "exclamationmark.triangle" : "info.circle")
				.foregroundStyle(.secondary)
		}
	}
}

/// A component this app version doesn't know: shown, never dropped, and not editable here.
private struct UnknownRow: View {
	let ctx: Context

	var body: some View {
		LabeledContent(ctx.label) {
			Text("Edit on the web")
		}
		.foregroundStyle(.secondary)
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

	public init(model: JSONRenderModel) {
		self.model = model
	}

	public var body: some View {
		if let tree = model.tree() {
			tree.content
		}
	}
}
