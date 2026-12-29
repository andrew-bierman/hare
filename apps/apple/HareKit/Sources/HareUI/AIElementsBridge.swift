import AIElementsSwift
import HareKit
import SwiftUI

#if !os(watchOS) && !os(tvOS)
/// Maps `HareUI` design tokens onto `AIElementsSwift`'s theme environment.
public enum HareAIElementsTheme {
	public static var standard: AIElementsTheme {
		AIElementsTheme(
			surface: HareColors.secondaryBackground,
			border: HareColors.secondaryLabel.opacity(0.16),
			accent: HareColors.accent,
			muted: HareColors.secondaryLabel,
			glassCornerRadius: HareRadius.lg
		)
	}
}

public extension View {
	/// Applies Hare's `AIElementsTheme` tokens to descendant `AIElementsSwift` components.
	func hareAIElementsTheme() -> some View {
		environment(\.aiElementsTheme, HareAIElementsTheme.standard)
	}
}

/// Maps `HareKit.UIPart.ToolPart.effectiveState` strings onto `AIElementsSwift.AIToolState`.
public func hareToolState(for effectiveState: String) -> AIToolState {
	switch effectiveState {
	case "input-streaming", "input-available", "approval-responded":
		.running
	case "approval-requested":
		.pending
	case "output-available":
		.completed
	case "output-error":
		.failed
	case "output-denied":
		.cancelled
	default:
		.pending
	}
}

/// Maps `HareKit` reasoning streaming state onto `AIElementsSwift.AIReasoningState`.
public func hareReasoningState(isStreaming: Bool, hasText: Bool) -> AIReasoningState {
	if isStreaming {
		return hasText ? .streaming : .waiting
	}
	return .completed
}

/// Bridges a `HareKit.UIPart.ToolPart` onto `AIElementsSwift.AITool` with Hare theme tokens.
public struct HareAIToolCard: View {
	private let part: UIPart.ToolPart
	private let inputText: String?
	private let outputText: String?
	private let initiallyExpanded: Bool

	public init(
		part: UIPart.ToolPart,
		inputText: String? = nil,
		outputText: String? = nil,
		initiallyExpanded: Bool = false
	) {
		self.part = part
		self.inputText = inputText
		self.outputText = outputText
		self.initiallyExpanded = initiallyExpanded
	}

	public var body: some View {
		AITool(
			title: part.name,
			state: hareToolState(for: part.effectiveState),
			input: inputText,
			output: outputText,
			error: part.errorText,
			initiallyExpanded: initiallyExpanded
		)
		.hareAIElementsTheme()
	}
}

/// Bridges `HareKit` reasoning summary text onto `AIElementsSwift.AIReasoning` with Hare theme tokens.
public struct HareAIReasoningDisclosure: View {
	private let summary: String
	private let isStreaming: Bool
	private let elapsedSeconds: TimeInterval?
	private let initiallyExpanded: Bool

	public init(
		summary: String,
		isStreaming: Bool,
		elapsedSeconds: TimeInterval? = nil,
		initiallyExpanded: Bool = false
	) {
		self.summary = summary
		self.isStreaming = isStreaming
		self.elapsedSeconds = elapsedSeconds
		self.initiallyExpanded = initiallyExpanded
	}

	public var body: some View {
		AIReasoning(
			summary: summary,
			state: hareReasoningState(isStreaming: isStreaming, hasText: !summary.isEmpty),
			elapsedSeconds: elapsedSeconds,
			initiallyExpanded: initiallyExpanded
		)
		.hareAIElementsTheme()
	}
}
#endif
