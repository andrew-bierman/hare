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

	/// Dynamic system-color syntax palette for `AICodeBlock` across light, dark, and high-contrast appearances.
	public static var codePalette: AICodePalette {
		AICodePalette(
			keyword: .purple,
			string: HareColors.success,
			comment: HareColors.secondaryLabel,
			number: HareColors.warning,
			plain: HareColors.label
		)
	}
}

/// Maps a Markdown fenced code block info string (e.g. `"tsx"`, `"swift title=App.swift"`) onto `AICodeLanguage`.
public func hareCodeLanguage(for fenceTag: String?) -> AICodeLanguage {
	guard let raw = fenceTag?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
		return .plainText
	}
	let token = raw.split(whereSeparator: \.isWhitespace).first.map(String.init)?.lowercased() ?? ""
	switch token {
	case "swift":
		return .swift
	case "ts", "tsx", "typescript", "js", "jsx", "javascript", "mjs", "cjs":
		return .typescript
	case "py", "python", "python3":
		return .python
	case "json", "jsonc", "jsonl", "ndjson":
		return .json
	case "sh", "bash", "zsh", "shell", "console":
		return .bash
	case "go", "golang":
		return .go
	default:
		return .plainText
	}
}

/// Returns an explicit header title when a Markdown fence tag names a format not directly represented
/// by `AICodeLanguage` (e.g. `"sql"`, `"yaml"`, `"rust"`), keeping known languages concise.
public func hareCodeBlockTitle(for fenceTag: String?, resolvedLanguage: AICodeLanguage) -> String? {
	guard resolvedLanguage == .plainText,
		let raw = fenceTag?.trimmingCharacters(in: .whitespacesAndNewlines),
		!raw.isEmpty
	else {
		return nil
	}
	let token = raw.split(whereSeparator: \.isWhitespace).first.map(String.init) ?? ""
	let lower = token.lowercased()
	if token.isEmpty || lower == "text" || lower == "plaintext" || lower == "txt" {
		return nil
	}
	return token
}

/// Bridges a Markdown fenced code block onto `AIElementsSwift.AICodeBlock` with Hare theme tokens,
/// syntax highlighting, Liquid Glass header, line-wrap/line-number controls, and `Equatable` diffing.
public struct HareAICodeBlock: View, Equatable {
	private let code: String
	private let languageTag: String?
	private let showsLineNumbers: Bool?

	public init(
		code: String,
		languageTag: String? = nil,
		showsLineNumbers: Bool? = nil
	) {
		self.code = code
		self.languageTag = languageTag
		self.showsLineNumbers = showsLineNumbers
	}

	nonisolated public static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.code == rhs.code
			&& lhs.languageTag == rhs.languageTag
			&& lhs.showsLineNumbers == rhs.showsLineNumbers
	}

	public var body: some View {
		let language = hareCodeLanguage(for: languageTag)
		let title = hareCodeBlockTitle(for: languageTag, resolvedLanguage: language)
		let lineNumbers = showsLineNumbers ?? (AICodeTokenizer.lineCount(for: code) >= 3)
		AICodeBlock(
			code,
			language: language,
			title: title,
			showsLineNumbers: lineNumbers,
			palette: HareAIElementsTheme.codePalette
		)
		.hareAIElementsTheme()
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
