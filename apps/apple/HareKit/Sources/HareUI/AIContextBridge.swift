import AIElementsSwift
import Foundation
import SwiftUI

#if !os(watchOS) && !os(tvOS)
/// Builds a clamped `AIContextBreakdown` for `HareAIContextMeter`.
public func hareContextBreakdown(
	system: Int = 0,
	history: Int = 0,
	tools: Int = 0,
	output: Int = 0,
	capacity: Int
) -> AIContextBreakdown {
	AIContextBreakdown(
		system: system,
		history: history,
		tools: tools,
		output: output,
		capacity: capacity
	)
}

/// Bridges `AIElementsSwift.AIContextMeter` with Hare design tokens and `Equatable` diffing.
public struct HareAIContextMeter: View, Equatable {
	private let breakdown: AIContextBreakdown
	private let initiallyPresented: Bool

	public init(breakdown: AIContextBreakdown, initiallyPresented: Bool = false) {
		self.breakdown = breakdown
		self.initiallyPresented = initiallyPresented
	}

	public init(
		system: Int = 0,
		history: Int = 0,
		tools: Int = 0,
		output: Int = 0,
		capacity: Int,
		initiallyPresented: Bool = false
	) {
		self.breakdown = hareContextBreakdown(
			system: system,
			history: history,
			tools: tools,
			output: output,
			capacity: capacity
		)
		self.initiallyPresented = initiallyPresented
	}

	nonisolated public static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.breakdown == rhs.breakdown && lhs.initiallyPresented == rhs.initiallyPresented
	}

	public var body: some View {
		AIContextMeter(breakdown: breakdown, initiallyPresented: initiallyPresented)
			.hareAIElementsTheme()
	}
}

/// Bridges `AIElementsSwift.AICitation` with Hare theme tokens and `Equatable` diffing.
public struct HareAIInlineCitation: View, Equatable {
	private let number: Int
	private let source: AICitationSource
	private let onOpen: ((URL) -> Void)?

	public init(number: Int, source: AICitationSource, onOpen: ((URL) -> Void)? = nil) {
		self.number = number
		self.source = source
		self.onOpen = onOpen
	}

	/// Convenience initializer accepting pure Swift types so app targets do not need `import AIElementsSwift`.
	public init(
		number: Int = 1,
		title: String,
		url: URL,
		snippet: String = "",
		onOpen: ((URL) -> Void)? = nil
	) {
		self.number = number
		self.source = AICitationSource(title: title, url: url, snippet: snippet)
		self.onOpen = onOpen
	}

	nonisolated public static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.number == rhs.number && lhs.source == rhs.source
	}

	public var body: some View {
		AICitation(number: number, source: source, onOpen: onOpen)
			.hareAIElementsTheme()
	}
}

/// Maps Hare chat turn activity flags onto `AIElementsSwift.AIStreamingPhase`.
public func hareStreamingPhase(
	isWorking: Bool,
	isStreaming: Bool,
	hasActiveTool: Bool
) -> AIStreamingPhase {
	if hasActiveTool { return .usingTool }
	if isStreaming { return .streaming }
	if isWorking { return .thinking }
	return .completed
}

/// Bridges `AIElementsSwift.AIStreamingIndicator` with Hare theme tokens and `Equatable` diffing.
public struct HareAIStreamingIndicator: View, Equatable {
	private let phase: AIStreamingPhase
	private let startedAt: Date
	private let finishedAt: Date?
	private let detail: String?

	public init(
		phase: AIStreamingPhase,
		startedAt: Date,
		finishedAt: Date? = nil,
		detail: String? = nil
	) {
		self.phase = phase
		self.startedAt = startedAt
		self.finishedAt = finishedAt
		self.detail = detail
	}

	/// Convenience initializer mapping Hare activity booleans without requiring `import AIElementsSwift`.
	public init(
		isWorking: Bool,
		isStreaming: Bool,
		hasActiveTool: Bool = false,
		startedAt: Date,
		finishedAt: Date? = nil,
		detail: String? = nil
	) {
		self.phase = hareStreamingPhase(
			isWorking: isWorking,
			isStreaming: isStreaming,
			hasActiveTool: hasActiveTool
		)
		self.startedAt = startedAt
		self.finishedAt = finishedAt
		self.detail = detail
	}

	nonisolated public static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.phase == rhs.phase
			&& lhs.startedAt == rhs.startedAt
			&& lhs.finishedAt == rhs.finishedAt
			&& lhs.detail == rhs.detail
	}

	public var body: some View {
		AIStreamingIndicator(
			phase: phase,
			startedAt: startedAt,
			finishedAt: finishedAt,
			detail: detail
		)
		.hareAIElementsTheme()
	}
}
#endif
