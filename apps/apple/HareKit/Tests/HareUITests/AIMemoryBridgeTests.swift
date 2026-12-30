#if !os(watchOS) && !os(tvOS)
import AIElementsSwift
#endif
import SwiftUI
import Testing
@testable import HareUI

@Suite("HareUI AI memory card parser and bridge")
struct AIMemoryBridgeTests {
	@Test func parsesMarkdownSectionsBulletsAndKeyValues() {
		let markdown = """
		## Preferences
		- **Tone**: Concise bullet summaries with clickable links
		- Prefer Swift 6 strict concurrency

		## Rules & Guidelines
		1. Never write temporary files to /tmp

		## Current Projects
		* Hare: Native Apple SwiftUI app

		## Recent History
		- Merged Liquid Glass charts PR

		---
		Timezone: America/Denver
		"""

		let entries = HareMemoryParser.parse(markdown)
		#expect(entries.count == 6)

		#expect(entries[0].title == "Tone")
		#expect(entries[0].content == "Concise bullet summaries with clickable links")
		#expect(entries[0].category == .preference)
		#expect(entries[0].section == "Preferences")

		#expect(entries[1].title == "Preferences")
		#expect(entries[1].content == "Prefer Swift 6 strict concurrency")
		#expect(entries[1].category == .preference)

		#expect(entries[2].category == .instruction)
		#expect(entries[2].content == "Never write temporary files to /tmp")

		#expect(entries[3].title == "Hare")
		#expect(entries[3].content == "Native Apple SwiftUI app")
		#expect(entries[3].category == .context)

		#expect(entries[4].category == .episode)
		#expect(entries[4].content == "Merged Liquid Glass charts PR")

		#expect(entries[5].title == "Timezone")
		#expect(entries[5].content == "America/Denver")
	}

	@Test func removesSingleLineWithoutAffectingNeighbors() {
		let markdown = "## Preferences\n- First note\n- Second note\n- Third note"
		let entries = HareMemoryParser.parse(markdown)
		#expect(entries.count == 3)

		let updated = HareMemoryParser.removing(lineIndex: entries[1].lineIndex, from: markdown)
		#expect(updated == "## Preferences\n- First note\n- Third note")

		// Out-of-bounds removal leaves document intact.
		#expect(HareMemoryParser.removing(lineIndex: 99, from: markdown) == markdown)
		#expect(HareMemoryParser.removing(lineIndex: -1, from: markdown) == markdown)
	}

	#if !os(watchOS) && !os(tvOS)
	@MainActor
	@Test func mapsCategoriesItemsAndEquatableMemoryList() {
		#expect(hareAIMemoryCategory(for: .preference) == .preference)
		#expect(hareAIMemoryCategory(for: .fact) == .fact)
		#expect(hareAIMemoryCategory(for: .instruction) == .instruction)
		#expect(hareAIMemoryCategory(for: .context) == .context)
		#expect(hareAIMemoryCategory(for: .episode) == .episode)

		let entryA = HareMemoryEntry(
			lineIndex: 1,
			title: "Tone",
			content: "Concise replies",
			category: .preference,
			section: "Preferences"
		)
		let entryB = HareMemoryEntry(
			lineIndex: 2,
			title: "Stack",
			content: "SwiftUI + iOS 26",
			category: .context,
			section: "Projects"
		)
		let item = hareAIMemoryItem(from: entryA)
		#expect(item.id == "line-1")
		#expect(item.title == "Tone")
		#expect(item.content == "Concise replies")
		#expect(item.category == .preference)
		#expect(item.source == "Preferences")

		let list1 = HareAIMemoryList(entries: [entryA])
		let list2 = HareAIMemoryList(entries: [entryA])
		let list3 = HareAIMemoryList(entries: [entryA, entryB])
		#expect(list1 == list2)
		#expect(list1 != list3)
	}
	#endif
}
