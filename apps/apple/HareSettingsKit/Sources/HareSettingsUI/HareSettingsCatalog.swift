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

typealias SettingsValue = JSONRenderCore.JSONValue
typealias SettingsContext = HareSettingsCatalog.Context

extension ComponentRenderContext {
	func string(_ name: String) -> String? { prop(name)?.stringValue }
	var label: String { string("label") ?? element.type }
	var hint: String? { string("hint") }
	var isDisabled: Bool { prop("disabled")?.boolValue ?? false }

	/// The value the field's `$bindState` points at.
	var boundValue: SettingsValue? {
		if let path = binding("value") { return stateValue(at: path) }
		return prop("value")
	}

	func bound<T>(_ read: @escaping (SettingsValue?) -> T, _ write: @escaping (T) -> SettingsValue) -> Binding<T> {
		let path = binding("value")
		let ctx = self
		return Binding(
			get: { read(path.flatMap { ctx.stateValue(at: $0) } ?? ctx.prop("value")) },
			set: { if let path { ctx.setState(at: path, to: write($0)) } }
		)
	}
}

/// The field's hint under its control, as the settings form has always shown it.
struct Hinted<Content: View>: View {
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
	let ctx: SettingsContext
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

	private static func recommendationUpdates(from rec: [String: SettingsValue]) -> [(path: String, value: SettingsValue)] {
		let raw: [(String, SettingsValue?)] = [
			("/definition/memory/maxTokens", rec["memory"]?.objectValue?["maxTokens"]?.objectValue?["recommended"]),
			("/definition/session/compactAfterTokens", rec["session"]?.objectValue?["compactAfterTokens"]?.objectValue?["recommended"]),
			("/definition/session/keepRecentTokens", rec["session"]?.objectValue?["keepRecentTokens"]?.objectValue?["recommended"]),
			("/definition/session/overflowGuardTokens", rec["session"]?.objectValue?["overflowGuardTokens"]?.objectValue?["recommended"]),
			("/definition/model/sampling/maxOutputTokens", rec["model"]?.objectValue?["sampling"]?.objectValue?["maxOutputTokens"]?.objectValue?["recommended"]),
			("/definition/model/sampling/temperature", rec["model"]?.objectValue?["sampling"]?.objectValue?["temperature"]?.objectValue?["recommended"]),
			("/definition/model/reasoningEffort", rec["model"]?.objectValue?["reasoningEffort"]?.objectValue?["recommended"]),
		]
		var result: [(path: String, value: SettingsValue)] = []
		result.reserveCapacity(raw.count)
		for (path, value) in raw {
			if let value { result.append((path, value)) }
		}
		return result
	}

	private var pendingOffer: (modelID: String, label: String, updates: [(path: String, value: SettingsValue)])? {
		guard let modelID = offeredForModel,
			modelID == currentModelID,
			let rec = ctx.prop("recommendationsByModel")?.objectValue?[modelID]?.objectValue
		else { return nil }
		let updates = Self.recommendationUpdates(from: rec)
		guard updates.contains(where: { ctx.stateValue(at: $0.path) != $0.value }) else { return nil }
		let label = ctx.prop("modelStatsByModel")?.objectValue?[modelID]?.objectValue?["label"]?.stringValue ?? modelID
		return (modelID, label, updates)
	}

	private func applyRecommendations(_ updates: [(path: String, value: SettingsValue)]) {
		for (path, value) in updates {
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
								applyRecommendations(offer.updates)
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
	let ctx: SettingsContext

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
	let ctx: SettingsContext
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

private struct NoticeRow: View {
	let ctx: SettingsContext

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
	let ctx: SettingsContext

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
	func listPickerStyle() -> some View {
		#if os(iOS)
			pickerStyle(.navigationLink)
		#else
			self
		#endif
	}

	/// Names, block labels and URLs are lowercase identifiers: the keyboard must not capitalize or correct them.
	@ViewBuilder
	func verbatimEntry(_ isVerbatim: Bool, isURL: Bool) -> some View {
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
	var nilIfEmpty: String? { isEmpty ? nil : self }
	/// "Servers" → "Server", for the list editor's Add button.
	var singular: String { hasSuffix("s") ? String(dropLast()) : self }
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
