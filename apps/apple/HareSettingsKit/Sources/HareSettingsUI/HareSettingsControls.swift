import JSONRenderCore
import JSONRenderSwiftUI
import SwiftUI

struct ToggleRow: View {
	let ctx: SettingsContext

	var body: some View {
		Toggle(isOn: ctx.bound({ $0?.boolValue ?? false }, { .bool($0) })) {
			Text(ctx.label)
			if let hint = ctx.hint { Text(hint) }
		}
		.disabled(ctx.isDisabled)
	}
}

struct StepperRow: View {
	let ctx: SettingsContext

	private static func recommendationText(
		recommended: SettingsValue?, scale: Double, minRaw: Double?, maxRaw: Double?
	) -> String? {
		guard let recommended else { return nil }
		let recStr = recommended.doubleValue.map { ($0 / scale).formatted() } ?? "provider default"
		if let minRaw, let maxRaw {
			return "Recommended: \(recStr) (range \((minRaw / scale).formatted())–\((maxRaw / scale).formatted()))."
		}
		return "Recommended: \(recStr)."
	}

	var body: some View {
		let scale = ctx.prop("scale")?.doubleValue ?? 1
		let step = ctx.prop("step")?.doubleValue ?? 1
		let integer = ctx.prop("integer")?.boolValue ?? false
		let minRaw = ctx.prop("min")?.doubleValue
		let maxRaw = ctx.prop("max")?.doubleValue
		let lower = minRaw.map { $0 / scale } ?? -Double.greatestFiniteMagnitude
		let upper = maxRaw.map { $0 / scale } ?? Double.greatestFiniteMagnitude
		let value = ctx.bound(
			{ ($0?.doubleValue ?? 0) / scale },
			{ shown in
				let stored = shown * scale
				return .number(integer ? stored.rounded() : stored)
			}
		)
		let recommendation = Self.recommendationText(
			recommended: ctx.prop("recommended"), scale: scale, minRaw: minRaw, maxRaw: maxRaw
		)
		let combinedHint = [ctx.hint, recommendation].compactMap(\.self).joined(separator: " ").nilIfEmpty
		let warning = ctx.string("warning")
			?? (maxRaw != nil && value.wrappedValue > upper
				? "Exceeds recommended maximum (\(upper.formatted()))."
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

struct PickerRow: View {
	let ctx: SettingsContext

	private struct Option: Identifiable {
		let value: String
		let label: String
		let detail: String?
		var id: String { value }
	}

	private func options(_ list: SettingsValue?) -> [Option] {
		guard let items = list?.arrayValue else { return [] }
		var result: [Option] = []
		result.reserveCapacity(items.count)
		for item in items {
			guard let object = item.objectValue, let value = object["value"]?.stringValue else { continue }
			result.append(
				Option(
					value: value,
					label: object["label"]?.stringValue ?? value,
					detail: object["detail"]?.stringValue
				)
			)
		}
		return result
	}

	/// The list for the current value of the field this one depends on (efforts for the chat model, speakers for the
	/// voice model); nil when it depends on none, or that value has no list.
	private func resolveDependentOptions() -> [Option]? {
		guard let by = ctx.prop("optionsBy")?.objectValue, let path = by["path"]?.stringValue,
			let key = ctx.stateValue(at: path)?.stringValue, let list = by["options"]?.objectValue?[key]
		else { return nil }
		return options(list)
	}

	var body: some View {
		let selection = Binding(
			get: { ctx.boundValue?.stringValue ?? "" },
			set: { choose($0) }
		)
		let dependent = resolveDependentOptions()
		let currentOptions = dependent ?? options(ctx.prop("options"))
		let selectedDetail = currentOptions.first(where: { $0.value == selection.wrappedValue })?.detail
		let sent = ctx.string("sentValue").map { "Sent: \($0)" }
		let recommended = ctx.string("recommended").map { "Recommended: \($0)." }
		let isEmptyDependent = dependent?.isEmpty == true
		let disabledHint = isEmptyDependent ? "Not supported by the selected model." : nil
		let hint = [selectedDetail, ctx.hint, recommended, sent, disabledHint]
			.compactMap(\.self).joined(separator: " ").nilIfEmpty
		if dependent == nil, ctx.prop("textWhenUnlisted")?.boolValue == true {
			Hinted(hint: hint) {
				TextField(ctx.label, text: selection)
					.verbatimEntry(true, isURL: false)
					.accessibilityIdentifier("settings.\(ctx.key)")
			}
			.disabled(ctx.isDisabled)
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
		return Picker(ctx.label, selection: selection) {
			ForEach(shown) { option in
				(Text(option.label) + Text(option.detail.map { " · \($0)" } ?? "").foregroundStyle(.secondary))
					.tag(option.value)
			}
		}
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

/// What a picker that also takes a value it does not list says about typing one.
private struct CustomEntry {
	let label: String
	let placeholder: String
	let hint: String?

	init?(_ prop: SettingsValue?) {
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

struct TextRow: View {
	let ctx: SettingsContext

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
