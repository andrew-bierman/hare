import Foundation
import Testing

@testable import HareKit

/// The spec hare-web builds today, as in `SettingsSpecTests`.
private func example() throws -> JSONValue {
	let url = ContractTests.repoRoot.appending(path: "packages/definition/schema/settings-spec.example.json")
	return try #require(try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url))["spec"])
}

private func children(_ id: String, in spec: JSONValue) -> [String] {
	spec["elements"]?[id]?["children"]?.array?.compactMap(\.string) ?? []
}

private func title(_ id: String, in spec: JSONValue) -> String? {
	spec["elements"]?[id]?["props"]?["title"]?.string
}

/// Every element the form can show, in order, repeats included.
private func reachable(_ spec: JSONValue) -> [String] {
	func walk(_ id: String) -> [String] { [id] + children(id, in: spec).flatMap(walk) }
	return spec["root"]?.string.map(walk) ?? []
}

/// The reachable elements that aren't containers: fields, notices and anything unknown.
private func fields(_ spec: JSONValue) -> [String] {
	reachable(spec).filter { id in
		!["Form", "Page", "Section", "Disclosure"].contains(spec["elements"]?[id]?["type"]?.string ?? "")
	}
}

struct SettingsArrangementTests {
	@Test func identityInstructionsAndModelComeFirstAndOpen() throws {
		let spec = SettingsArrangement.arrange(try example())
		let first = try #require(children("settings", in: spec).first)
		#expect(title(first, in: spec) == "General")
		#expect(spec["elements"]?["settings"]?["props"]?["pages"]?.array?.first?["title"] == "General")
		let sections = children(first, in: spec)
		#expect(sections.compactMap { title($0, in: spec) } == ["Identity", "Instructions", "Model", "Advanced"])
		#expect(children(sections[0], in: spec) == [
			"name", "description", "persona.style", "persona.mascot", "persona.finish", "persona.color",
			"persona.mascotColor", "more-0", "timezone",
		])
		#expect(children("more-0", in: spec) == [
			"persona.eyeColor", "persona.mood", "persona.expression", "persona.depth", "persona.followPointer",
		])
		#expect(spec["elements"]?["more-0"]?["visible"] == spec["elements"]?["persona.mood"]?["visible"])
		#expect(children(sections[1], in: spec) == ["instructions"])
		#expect(children(sections[2], in: spec).first == "model.id")
	}

	@Test func everyFieldStaysReachableExactlyOnce() throws {
		let before = try example()
		let after = SettingsArrangement.arrange(before)
		#expect(fields(after).count == Set(fields(after)).count)
		#expect(Set(fields(after)) == Set(fields(before)))
		for id in fields(before) {
			#expect(after["elements"]?[id] == before["elements"]?[id], "\(id)")
		}
		for id in reachable(after) { #expect(after["elements"]?[id] != nil, "\(id)") }
	}

	@Test func theDefinitionBeingEditedIsUntouched() throws {
		let before = try example()
		let after = SettingsArrangement.arrange(before)
		#expect(after["state"] == before["state"])
		#expect(after["root"] == before["root"])
	}

	@Test func tuningIsTuckedAwayWithItsFooter() throws {
		let before = try example()
		let after = SettingsArrangement.arrange(before)
		func groups(_ page: String) -> [String] {
			children("advanced-\(page)", in: after)
		}
		#expect(groups("page-model").compactMap { title($0, in: after) } == ["Timeout and Caching", "Sampling", "Spend Limits"])
		#expect(groups("page-chat").compactMap { title($0, in: after) } == ["Turn Limits", "Compaction", "Structured output", "Tracing"])
		let compaction = try #require(groups("page-chat").first { title($0, in: after) == "Compaction" })
		#expect(
			after["elements"]?[compaction]?["props"]?["footer"]
				== before["elements"]?["section-chat-2"]?["props"]?["footer"])
	}

	@Test func anythingUnknownStaysWhereTheServerPutIt() {
		let spec: JSONValue = [
			"root": "settings",
			"elements": [
				"settings": ["type": "Form", "props": ["pages": [["id": "p", "title": "Model"], ["id": "q", "title": "New"]]],
					"children": ["notice", "p", "q"]],
				"notice": ["type": "Notice"],
				"p": ["type": "Page", "props": ["title": "Model"], "children": ["agent", "widget"]],
				"agent": ["type": "Section", "props": ["title": "Agent"], "children": ["name", "nickname"]],
				"widget": ["type": "FutureWidget"],
				"q": ["type": "Page", "props": ["title": "New"], "children": ["novel"]],
				"novel": ["type": "Section", "props": ["title": "Novel"], "children": ["novel.field"]],
				"name": ["type": "TextField"], "nickname": ["type": "TextField"], "novel.field": ["type": "Toggle"],
			],
		]
		let arranged = SettingsArrangement.arrange(spec)
		#expect(children("settings", in: arranged) == ["notice", "p", "q"])
		#expect(children("p", in: arranged) == ["leading-0", "agent", "widget"])
		#expect(children("agent", in: arranged) == ["nickname"])
		#expect(children("q", in: arranged) == ["novel"])
		#expect(arranged["elements"]?["novel"] == spec["elements"]?["novel"])
	}

	@Test func aPageLeftEmptyIsDropped() {
		let spec: JSONValue = [
			"root": "settings",
			"elements": [
				"settings": ["type": "Form", "props": ["pages": [["id": "p", "title": "Model"], ["id": "q", "title": "Chat"]]],
					"children": ["p", "q"]],
				"p": ["type": "Page", "props": ["title": "Model"], "children": ["model"]],
				"model": ["type": "Section", "props": ["title": "Model"], "children": ["model.id"]],
				"q": ["type": "Page", "props": ["title": "Chat"], "children": ["text"]],
				"text": ["type": "Section", "props": ["title": "Instructions", "footer": "Read every turn."],
					"children": ["instructions"]],
				"model.id": ["type": "Picker"], "instructions": ["type": "TextField"],
			],
		]
		let arranged = SettingsArrangement.arrange(spec)
		#expect(children("settings", in: arranged) == ["p"])
		#expect(arranged["elements"]?["settings"]?["props"]?["pages"] == [["id": "p", "title": "General"]])
		#expect(arranged["elements"]?["leading-1"]?["props"]?["footer"] == "Read every turn.")
	}

	@Test func aSpecWithoutPagesIsLeftAlone() {
		let spec: JSONValue = ["root": "f", "elements": ["f": ["type": "Form", "children": ["name"]], "name": ["type": "TextField"]]]
		#expect(SettingsArrangement.arrange(spec) == spec)
		#expect(SettingsArrangement.arrange(.null) == .null)
		#expect(SettingsArrangement.arrange([:]) == [:])
		let missingRoot: JSONValue = ["elements": [:]]
		#expect(SettingsArrangement.arrange(missingRoot) == missingRoot)
	}
}
