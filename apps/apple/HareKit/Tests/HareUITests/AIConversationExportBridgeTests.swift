import AIElementsSwift
import Foundation
import HareKit
import Testing
@testable import HareUI

#if !os(watchOS) && !os(tvOS)
@Suite("HareUI conversation export bridge")
struct AIConversationExportBridgeTests {
	@Test func mapsRolesTimestampsSummariesAndToolOnlyTurns() {
		#expect(hareExportRole(for: .user) == .user)
		#expect(hareExportRole(for: .assistant) == .assistant)
		#expect(hareExportRole(for: .system) == .system)

		let t1 = Date(timeIntervalSince1970: 1_700_000_000)
		let t2 = Date(timeIntervalSince1970: 1_700_000_060)
		let messages: [UIMessage] = [
			UIMessage(
				id: "\(ChatSession.summaryPrefix)1",
				role: .system,
				parts: [.object(["type": .string("text"), "text": .string("Prior context summary")])]
			),
			UIMessage(
				id: "m1",
				role: .user,
				parts: [.object(["type": .string("text"), "text": .string("  Check weather  ")])]
			),
			UIMessage(
				id: "m2",
				role: .assistant,
				parts: [.object([
					"type": .string("tool-web_search"),
					"toolCallId": .string("c1"),
					"state": .string("output-available"),
				])]
			),
			UIMessage(id: "m_empty", role: .assistant, parts: []),
		]

		let exported = hareExportMessages(from: messages, times: ["m1": t1, "m2": t2])
		#expect(exported.count == 3)
		#expect(exported[0].title == "Conversation Summary")
		#expect(exported[0].role == .system)
		#expect(exported[1].text == "Check weather")
		#expect(exported[1].timestamp == t1)
		#expect(exported[2].text.contains("Tools used:"))
		#expect(exported[2].timestamp == t2)

		let markdown = AIConversationExporter.export(exported, format: .markdown, title: "Hare Agent")
		#expect(markdown.contains("Hare Agent"))
		#expect(markdown.contains("Check weather"))
	}

	@MainActor
	@Test func exportSheetInstantiatesCleanly() {
		let msg = UIMessage(
			id: "m1",
			role: .user,
			parts: [.object(["type": .string("text"), "text": .string("Hello")])]
		)
		_ = HareAIConversationExportSheet(messages: [msg], title: "Assistant") {}
	}
}
#endif
