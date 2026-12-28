import Foundation

/// Reorders the server's settings spec for a phone-sized form: identity, instructions and the model first and
/// open, tuning tucked into disclosure groups. It only moves elements it knows between sections; anything else
/// stays where the server put it, and the spec's state (the definition being edited) is never touched, so a
/// save still sends all of it.
public enum SettingsArrangement {
	/// A section, or a disclosure group, being put together.
	private struct Block {
		let title: String
		/// Element ids to take. One ending in "." takes everything under it.
		var takes: [String] = []
		var footer: String?
		var fields: [String] = []

		func matches(_ id: String) -> Bool {
			takes.contains { $0.hasSuffix(".") ? id.hasPrefix($0) : id == $0 }
		}
	}

	/// Moved to the top of the first page, in this order.
	private static let leading = [
		Block(title: "Identity", takes: ["name", "description", "timezone"]),
		Block(title: "Instructions", takes: ["instructions"]),
	]

	/// Fields that go into a disclosure group at the end of their own page.
	private static let advanced = [
		Block(title: "Sampling", takes: ["model.sampling."]),
		Block(title: "Timeout and Caching", takes: ["model.requestTimeoutMs", "model.sessionAffinity"]),
		Block(title: "Spend Limits", takes: ["limits."]),
		Block(title: "Turn Limits", takes: ["loop.maxSteps", "loop.stallTimeoutMs"]),
		Block(title: "Approvals", takes: ["tools.approval."]),
		Block(title: "Result Size", takes: ["tools.maxResultChars"]),
		Block(title: "Schedule Limits", takes: ["schedules.maxPerAgent", "schedules.minIntervalMinutes"]),
		Block(title: "Speech Tuning", takes: ["voice.keyterms", "voice.plainSpeech", "voice.minTranscriptChars"]),
		Block(title: "Connection", takes: ["mcp.connectTimeoutMs"]),
	]

	/// Sections that are advanced as a whole, by title, so their future fields are too.
	private static let advancedSections: Set<String> = [
		"sampling", "limits", "compaction", "structured output", "tracing", "observability", "debug", "debugging",
		"diagnostics",
	]

	public static func arrange(_ spec: JSONValue) -> JSONValue {
		guard let root = spec["root"]?.string, var elements = spec["elements"]?.object, let form = elements[root] else {
			return spec
		}
		let pages = children(of: form).filter { elements[$0]?["type"] == "Page" }
		guard let first = pages.first else { return spec }

		var leading = leading
		var emptied: Set<String> = []
		for page in pages {
			let before = children(of: elements[page])
			var after: [String] = []
			var groups: [Block] = []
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
				/// Where the section's last moved field went, to keep the footer with it.
				var lead: Int?
				var group: Int?
				for field in fields {
					if let index = leading.firstIndex(where: { $0.matches(field) }) {
						leading[index].fields.append(field)
						lead = index
					} else if let name = isAdvanced ? title : advanced.first(where: { $0.matches(field) })?.title {
						let index = groups.firstIndex { $0.title == name } ?? groups.endIndex
						if index == groups.endIndex { groups.append(Block(title: name)) }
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
		for (index, block) in leading.enumerated() where !block.fields.isEmpty {
			var block = block
			let order = block.takes
			block.fields.sort { (order.firstIndex(of: $0) ?? 0) < (order.firstIndex(of: $1) ?? 0) }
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
		arranged["children"] = .array(children(of: form).filter { !emptied.contains($0) }.map { .string($0) })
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
