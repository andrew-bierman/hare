import JSONRenderCore
import JSONRenderSwiftUI
import SwiftUI

/// An array of strings (key terms) or objects (MCP servers): one row per item, add and delete.
struct ListEditorRow: View {
	let ctx: SettingsContext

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
				options: object?["options"]?.arrayValue?.compactMap(\.stringValue) ?? []
			)
		}
	}

	var body: some View {
		let items = ctx.bound({ $0?.arrayValue ?? [] }, { .array($0) })
		let isStringList = ctx.string("itemKind") == "string"
		let maxItems = ctx.prop("maxItems")?.intValue
		let supportsMilestones = ctx.prop("supportsMilestones")?.boolValue == true
		let supportsToolsAllowlist = ctx.prop("supportsToolsAllowlist")?.boolValue == true
		let singularLabel = ctx.label.singular
		let fields = isStringList ? [] : fields

		ForEach(items.wrappedValue.indices, id: \.self) { index in
			VStack(alignment: .leading) {
				if isStringList {
					stringItemControl(index: index, singularLabel: singularLabel, items: items)
				} else {
					ForEach(fields) { field in
						itemControl(field, index: index, items: items)
							.accessibilityIdentifier("settings.\(ctx.key).\(index).\(field.key)")
					}
					if supportsMilestones {
						milestonesControl(index: index, items: items)
					}
					if supportsToolsAllowlist {
						toolsAllowlistControl(index: index, items: items)
					}
				}
			}
			.swipeActions {
				Button("Delete", systemImage: "trash", role: .destructive) {
					items.wrappedValue.remove(at: index)
				}
				.accessibilityLabel("Delete \(singularLabel) \(index + 1)")
			}
			.contextMenu {
				Button("Delete", systemImage: "trash", role: .destructive) {
					items.wrappedValue.remove(at: index)
				}
				.accessibilityLabel("Delete \(singularLabel) \(index + 1)")
			}
		}
		.disabled(ctx.isDisabled)
		if items.wrappedValue.isEmpty {
			Text("None").foregroundStyle(.secondary)
		}
		if !ctx.isDisabled, maxItems.map({ items.wrappedValue.count < $0 }) ?? true {
			Button("Add \(singularLabel)", systemImage: "plus") {
				if isStringList {
					items.wrappedValue.append(.string(""))
				} else {
					var item: [String: SettingsValue] = [:]
					item.reserveCapacity(fields.count)
					for field in fields {
						switch field.kind {
						case "toggle": item[field.key] = .bool(false)
						case "choice": item[field.key] = field.options.first.map(SettingsValue.string) ?? .null
						default: item[field.key] = .string("")
						}
					}
					items.wrappedValue.append(.object(item))
				}
			}
			.accessibilityIdentifier("settings.\(ctx.key).add")
		}
	}

	private static func parseCommaSeparated(_ raw: String) -> [String] {
		raw.split(separator: ",")
			.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
			.filter { !$0.isEmpty }
	}

	@ViewBuilder
	private func stringItemControl(index: Int, singularLabel: String, items: Binding<[SettingsValue]>) -> some View {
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
		TextField("\(singularLabel) \(index + 1)", text: value)
	}

	@ViewBuilder
	private func itemControl(_ field: ItemField, index: Int, items: Binding<[SettingsValue]>) -> some View {
		let value = Binding<SettingsValue?>(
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
	private func milestonesControl(index: Int, items: Binding<[SettingsValue]>) -> some View {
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
				let parsed = Self.parseCommaSeparated(raw)
				if parsed.isEmpty {
					object.removeValue(forKey: "milestones")
				} else {
					var milestones = object["milestones"]?.objectValue ?? [:]
					milestones["names"] = .array(parsed.map(SettingsValue.string))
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
	private func toolsAllowlistControl(index: Int, items: Binding<[SettingsValue]>) -> some View {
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
				let parsed = Self.parseCommaSeparated(raw)
				object["toolsAllowlist"] = .array(parsed.map(SettingsValue.string))
				items.wrappedValue[index] = .object(object)
			}
		)
		TextField("Tools allowlist (comma-separated)", text: binding)
			.verbatimEntry(true, isURL: false)
	}
}
