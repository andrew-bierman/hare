import AIElementsSwift
import Foundation
import HareKit
import SwiftUI

#if !os(watchOS) && !os(tvOS)
/// Value-type transcript turn passed into `HareAICallTranscriptionView` and unit tests.
public struct HareCallTranscriptEntry: Identifiable, Equatable, Sendable {
	public let id: String
	public let role: VoiceRole
	public let text: String

	public init(id: String, role: VoiceRole, text: String) {
		self.id = id
		self.role = role
		self.text = text
	}

	public init(_ line: VoiceSession.Line) {
		self.id = String(line.id)
		self.role = line.role
		self.text = line.text
	}
}

/// Converts voice call transcript turns into speaker-diarized `AITranscriptSegment` items for
/// search, speaker filtering, and Plain Text / Markdown / WebVTT / SRT export.
public func hareTranscriptSegments(
	from entries: [HareCallTranscriptEntry],
	agentName: String
) -> [AITranscriptSegment] {
	let trimmedAgent = agentName.trimmingCharacters(in: .whitespacesAndNewlines)
	let assistantLabel = trimmedAgent.isEmpty ? "Assistant" : trimmedAgent
	var segments: [AITranscriptSegment] = []
	segments.reserveCapacity(entries.count)
	for entry in entries {
		let trimmedText = entry.text.trimmingCharacters(in: .whitespacesAndNewlines)
		guard !trimmedText.isEmpty else { continue }
		let speaker = entry.role == .user ? "You" : assistantLabel
		segments.append(
			AITranscriptSegment(
				id: entry.id,
				speaker: speaker,
				startTime: TimeInterval(segments.count),
				text: trimmedText
			)
		)
	}
	return segments
}

/// Converts `VoiceSession.Line` items into `AITranscriptSegment` values.
public func hareTranscriptSegments(
	from lines: [VoiceSession.Line],
	agentName: String
) -> [AITranscriptSegment] {
	hareTranscriptSegments(from: lines.map(HareCallTranscriptEntry.init), agentName: agentName)
}

/// Bridges a Hare voice call transcript onto `AIElementsSwift.AITranscription` with search,
/// speaker filter chips, multi-format export, and `Equatable` diffing.
public struct HareAICallTranscriptionView: View, Equatable {
	private let title: String
	private let segments: [AITranscriptSegment]
	private let showsSearch: Bool

	public init(
		entries: [HareCallTranscriptEntry],
		agentName: String,
		title: String = "Call Transcript",
		showsSearch: Bool = true
	) {
		self.title = title
		self.segments = hareTranscriptSegments(from: entries, agentName: agentName)
		self.showsSearch = showsSearch
	}

	public init(
		lines: [VoiceSession.Line],
		agentName: String,
		title: String = "Call Transcript",
		showsSearch: Bool = true
	) {
		self.init(
			entries: lines.map(HareCallTranscriptEntry.init),
			agentName: agentName,
			title: title,
			showsSearch: showsSearch
		)
	}

	nonisolated public static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.title == rhs.title
			&& lhs.segments == rhs.segments
			&& lhs.showsSearch == rhs.showsSearch
	}

	public var body: some View {
		AITranscription(
			title: title,
			segments: segments,
			showsSearch: showsSearch
		)
		.hareAIElementsTheme()
	}
}
#endif
