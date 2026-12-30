import AIElementsSwift
import HareKit
import Testing
@testable import HareUI

#if !os(watchOS) && !os(tvOS)
@Suite("HareUI call transcription bridge")
struct AITranscriptionBridgeTests {
	@Test func mapsSpeakersFiltersBlankTurnsAndExportsFormats() {
		let entries = [
			HareCallTranscriptEntry(id: "1", role: .user, text: "  Summarize my inbox  "),
			HareCallTranscriptEntry(id: "2", role: .assistant, text: "   "),
			HareCallTranscriptEntry(id: "3", role: .assistant, text: "You have two urgent messages."),
		]
		let segments = hareTranscriptSegments(from: entries, agentName: "Briefing")
		#expect(segments.count == 2)
		#expect(segments[0].speaker == "You")
		#expect(segments[0].text == "Summarize my inbox")
		#expect(segments[1].speaker == "Briefing")
		#expect(segments[1].text == "You have two urgent messages.")

		let fallback = hareTranscriptSegments(from: [entries[2]], agentName: "   ")
		#expect(fallback.first?.speaker == "Assistant")

		let markdown = AITranscriptionFormatter.export(segments, format: .markdown)
		#expect(markdown.contains("You"))
		#expect(markdown.contains("Briefing"))

		let vtt = AITranscriptionFormatter.export(segments, format: .webVTT)
		#expect(vtt.contains("WEBVTT"))
	}

	@MainActor
	@Test func callTranscriptionViewEquatableComparesNormalizedSegments() {
		let a = [HareCallTranscriptEntry(id: "1", role: .user, text: "Hello")]
		let b = [
			HareCallTranscriptEntry(id: "1", role: .user, text: "Hello"),
			HareCallTranscriptEntry(id: "2", role: .assistant, text: "   "),
		]
		let c = [HareCallTranscriptEntry(id: "1", role: .user, text: "Goodbye")]
		#expect(
			HareAICallTranscriptionView(entries: a, agentName: "Hare")
				== HareAICallTranscriptionView(entries: b, agentName: "Hare")
		)
		#expect(
			HareAICallTranscriptionView(entries: a, agentName: "Hare")
				!= HareAICallTranscriptionView(entries: c, agentName: "Hare")
		)
	}
}
#endif
