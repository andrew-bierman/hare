import Foundation

/// Reorders the server's settings spec for a phone-sized form: identity, instructions and the model first and
/// open, tuning tucked into disclosure groups. It only moves elements it knows between sections; anything else
/// stays where the server put it, and the spec's state (the definition being edited) is never touched, so a
/// save still sends all of it.
public enum SettingsArrangement {
	/// A section, or a disclosure group, being put together.
	private struct Block {
		let title: String
		var footer: String?
		var fields: [String] = []
	}

	/// Moved to the top of the first page, in this order.
	private static let leadingTitles = ["Identity", "Instructions"]

	/// O(1) lookup from field id to its leading block index and display order within that block.
	private static let leadingFieldIndex: [String: (block: Int, order: Int)] = [
		"name": (0, 0),
		"description": (0, 1),
		"persona.style": (0, 2),
		"persona.mascot": (0, 3),
		"persona.finish": (0, 4),
		"persona.color": (0, 5),
		"persona.mascotColor": (0, 6),
		"persona.eyeColor": (0, 7),
		"persona.mood": (0, 8),
		"persona.expression": (0, 9),
		"persona.depth": (0, 10),
		"persona.followPointer": (0, 11),
		"timezone": (0, 12),
		"instructions": (1, 0),
	]

	/// Identity fields folded into a "More" group where the first of them stands, so the avatar stays short.
	private static let foldedFields: Set<String> = [
		"persona.eyeColor", "persona.mood", "persona.expression", "persona.depth", "persona.followPointer",
	]

	/// O(1) lookup from exact field id to its advanced disclosure group title.
	private static let advancedExactField: [String: String] = [
		"model.requestTimeoutMs": "Timeout and Caching",
		"model.sessionAffinity": "Timeout and Caching",
		"loop.maxSteps": "Turn Limits",
		"loop.stallTimeoutMs": "Turn Limits",
		"tools.maxResultChars": "Result Size",
		"schedules.maxPerAgent": "Schedule Limits",
		"schedules.minIntervalMinutes": "Schedule Limits",
		"voice.keyterms": "Speech Tuning",
		"voice.plainSpeech": "Speech Tuning",
		"voice.minTranscriptChars": "Speech Tuning",
		"mcp.connectTimeoutMs": "Connection",
	]

	/// Prefix rules for advanced field namespaces (checked only when exact lookup misses).
	private static let advancedPrefixFields: [(prefix: String, title: String)] = [
		("model.sampling.", "Sampling"),
		("limits.", "Spend Limits"),
		("tools.approval.", "Approvals"),
	]

	/// Sections that are advanced as a whole, by title, so their future fields are too.
	private static let advancedSections: Set<String> = [
		"sampling", "limits", "compaction", "structured output", "tracing", "observability", "debug", "debugging",
		"diagnostics",
	]

	private static func advancedGroupTitle(for field: String) -> String? {
		if let exact = advancedExactField[field] { return exact }
		for rule in advancedPrefixFields where field.hasPrefix(rule.prefix) {
			return rule.title
		}
		return nil
	}

	public static func arrange(_ spec: JSONValue) -> JSONValue {
		guard let root = spec["root"]?.string, var elements = spec["elements"]?.object, let form = elements[root] else {
			return spec
		}
		let formChildren = children(of: form)
		let pages = formChildren.filter { elements[$0]?["type"] == "Page" }
		guard let first = pages.first else { return spec }

		var leading = leadingTitles.map { Block(title: $0) }
		var emptied: Set<String> = []
		for page in pages {
			let before = children(of: elements[page])
			var after: [String] = []
			after.reserveCapacity(before.count + 1)
			var groups: [Block] = []
			var groupIndexByTitle: [String: Int] = [:]
			for id in before {
				guard let section = elements[id], section["type"] == "Section" else {
					after.append(id)
					continue
				}
				let title = section["props"]?["title"]?.string ?? ""
				let footer = section["props"]?["footer"]?.string
				let isAdvanced = advancedSections.contains(title.lowercased())
				let fields = children(of: section)
				var rest: [String] = []
				rest.reserveCapacity(fields.count)
				/// Where the section's last moved field went, to keep the footer with it.
				var lead: Int?
				var group: Int?
				for field in fields {
					if let entry = leadingFieldIndex[field] {
						leading[entry.block].fields.append(field)
						lead = entry.block
					} else if let name = isAdvanced ? title : advancedGroupTitle(for: field) {
						let index: Int
						if let existing = groupIndexByTitle[name] {
							index = existing
						} else {
							index = groups.endIndex
							groupIndexByTitle[name] = index
							groups.append(Block(title: name))
						}
						groups[index].fields.append(field)
						group = index
					} else {
						rest.append(field)
					}
				}
				if rest.count == fields.count {
					after.append(id)
				} else if rest.isEmpty {
					elements[id] = nil
					if let group {
						groups[group].footer = groups[group].footer ?? footer
					} else if let lead {
						leading[lead].footer = leading[lead].footer ?? footer
					}
				} else {
					var section = section
					section["children"] = .array(rest.map { .string($0) })
					// The instructions moved to the first page; what's left here is memory and context blocks.
					if title == "Instructions" { section["props"]?["title"] = "Memory and Context" }
					elements[id] = section
					after.append(id)
				}
			}
			if !groups.isEmpty {
				var ids: [String] = []
				ids.reserveCapacity(groups.count)
				for (index, group) in groups.enumerated() {
					let id = "disclosure-\(page)-\(index)"
					elements[id] = element("Disclosure", group)
					ids.append(id)
				}
				let id = "advanced-\(page)"
				elements[id] = element("Section", Block(title: "Advanced", fields: ids))
				after.append(id)
			}
			elements[page]?["children"] = .array(after.map { .string($0) })
			if after.isEmpty, !before.isEmpty, page != first { emptied.insert(page) }
		}

		var top: [String] = []
		top.reserveCapacity(leading.count)
		for (index, block) in leading.enumerated() where !block.fields.isEmpty {
			var block = block
			block.fields.sort { (leadingFieldIndex[$0]?.order ?? 0) < (leadingFieldIndex[$1]?.order ?? 0) }
			let folded = block.fields.filter { foldedFields.contains($0) }
			if let at = block.fields.firstIndex(where: { foldedFields.contains($0) }) {
				var more = element("Disclosure", Block(title: "More", fields: folded))
				// The group goes when its fields do: only a mascot has them.
				if let visible = elements[folded[0]]?["visible"] { more["visible"] = visible }
				elements["more-\(index)"] = more
				block.fields.removeAll { foldedFields.contains($0) }
				block.fields.insert("more-\(index)", at: at)
			}
			let id = "leading-\(index)"
			elements[id] = element("Section", block)
			top.append(id)
		}
		if !top.isEmpty {
			let ids = top + children(of: elements[first])
			elements[first]?["children"] = .array(ids.map { .string($0) })
			elements[first]?["props"]?["title"] = "General"
		}

		// The form lists its pages twice: as children, and with titles for the page picker.
		var arranged = form
		arranged["children"] = .array(formChildren.filter { !emptied.contains($0) }.map { .string($0) })
		if let titles = form["props"]?["pages"]?.array {
			arranged["props"]?["pages"] = .array(titles.compactMap { page in
				guard let id = page["id"]?.string else { return page }
				if emptied.contains(id) { return nil }
				var page = page
				if id == first, !top.isEmpty { page["title"] = "General" }
				return page
			})
		}
		elements[root] = arranged
		var spec = spec
		spec["elements"] = .object(elements)
		return spec
	}

	private static func children(of element: JSONValue?) -> [String] {
		element?["children"]?.array?.compactMap(\.string) ?? []
	}

	private static func element(_ type: String, _ block: Block) -> JSONValue {
		[
			"type": .string(type),
			"props": ["title": .string(block.title), "footer": block.footer.map { JSONValue.string($0) } ?? .null],
			"children": .array(block.fields.map { .string($0) }),
		]
	}
}
