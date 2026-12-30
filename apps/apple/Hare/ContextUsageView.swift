import HareKit
import HareUI
import SwiftUI

/// Per-category estimated token counts for the active context window.
struct ContextUsageBreakdown: Equatable, Sendable {
	let system: Int
	let history: Int
	let tools: Int
	let output: Int
	let capacity: Int

	var usedTokens: Int { system + history + tools + output }

	var fraction: Double {
		guard capacity > 0 else { return 0 }
		return min(1, Double(usedTokens) / Double(capacity))
	}
}

/// Rough token estimate (~4 chars/token) for the active verbatim context window, matching `estimateContextTokens` on web.
enum ContextUsageEstimator {
	private final class MessageBucketChars: NSObject {
		let system: Int
		let history: Int
		let tools: Int
		let output: Int

		var total: Int { system + history + tools + output }

		init(system: Int, history: Int, tools: Int, output: Int) {
			self.system = system
			self.history = history
			self.tools = tools
			self.output = output
		}
	}

	@MainActor
	private static let messageBucketCache: NSCache<NSString, MessageBucketChars> = {
		let cache = NSCache<NSString, MessageBucketChars>()
		cache.countLimit = 512
		return cache
	}()

	@MainActor
	static func estimateTokens(in messages: [UIMessage]) -> Int {
		estimateTokens(inSlice: messages[...], latestVolatile: false)
	}

	/// Estimates tokens for the active verbatim window after the latest compaction summary without
	/// slicing a copy of `messages` or thrashing the cache on the volatile streaming message.
	@MainActor
	static func estimateTokens(inTranscript messages: [UIMessage]) -> Int {
		let startIndex = messages.lastIndex(where: { $0.id.hasPrefix(ChatSession.summaryPrefix) })
			.map { messages.index(after: $0) } ?? messages.startIndex
		return estimateTokens(inSlice: messages[startIndex...], latestVolatile: true)
	}

	/// Estimates a per-category token breakdown (`system`, `history`, `tools`, `output`) for the active
	/// verbatim window in a single cached UTF-8 pass.
	@MainActor
	static func estimateBreakdown(inTranscript messages: [UIMessage], capacity: Int) -> ContextUsageBreakdown {
		let startIndex = messages.lastIndex(where: { $0.id.hasPrefix(ChatSession.summaryPrefix) })
			.map { messages.index(after: $0) } ?? messages.startIndex
		let slice = messages[startIndex...]
		guard !slice.isEmpty else {
			return ContextUsageBreakdown(system: 0, history: 0, tools: 0, output: 0, capacity: max(1, capacity))
		}
		var systemChars = 0
		var historyChars = 0
		var toolChars = 0
		var outputChars = 0
		let lastIndex = slice.index(before: slice.endIndex)
		var index = slice.startIndex
		while index < slice.endIndex {
			let isVolatile = index == lastIndex
			let buckets = bucketCounts(for: slice[index], cacheResult: !isVolatile)
			systemChars += buckets.system
			historyChars += buckets.history
			toolChars += buckets.tools
			outputChars += buckets.output
			slice.formIndex(after: &index)
		}
		return ContextUsageBreakdown(
			system: tokens(forChars: systemChars),
			history: tokens(forChars: historyChars),
			tools: tokens(forChars: toolChars),
			output: tokens(forChars: outputChars),
			capacity: max(1, capacity)
		)
	}

	@MainActor
	private static func estimateTokens(inSlice messages: ArraySlice<UIMessage>, latestVolatile: Bool) -> Int {
		guard !messages.isEmpty else { return 0 }
		var chars = 0
		let lastIndex = messages.index(before: messages.endIndex)
		var index = messages.startIndex
		while index < messages.endIndex {
			let isVolatile = latestVolatile && index == lastIndex
			chars += bucketCounts(for: messages[index], cacheResult: !isVolatile).total
			messages.formIndex(after: &index)
		}
		return tokens(forChars: chars)
	}

	private static func tokens(forChars chars: Int) -> Int {
		guard chars > 0 else { return 0 }
		return (chars + 3) / 4
	}

	@MainActor
	private static func bucketCounts(for message: UIMessage, cacheResult: Bool) -> MessageBucketChars {
		let key: NSString? = cacheResult ? "\(message.id):\(message.parts.count)" as NSString : nil
		if let key, let cached = messageBucketCache.object(forKey: key) {
			return cached
		}
		var textChars = 0
		var toolChars = 0
		for part in message.uiParts {
			switch part {
			case .text(let text, _), .reasoning(let text, _):
				textChars += text.utf8.count
			case .tool(let tool):
				if let input = tool.input { toolChars += jsonCharCount(input) }
				if let output = tool.output { toolChars += jsonCharCount(output) }
				if let errorText = tool.errorText { toolChars += errorText.utf8.count }
			default:
				break
			}
		}
		let buckets: MessageBucketChars
		switch message.role {
		case .system:
			buckets = MessageBucketChars(system: textChars, history: 0, tools: toolChars, output: 0)
		case .user:
			buckets = MessageBucketChars(system: 0, history: textChars, tools: toolChars, output: 0)
		case .assistant:
			buckets = MessageBucketChars(system: 0, history: 0, tools: toolChars, output: textChars)
		}
		if let key {
			messageBucketCache.setObject(buckets, forKey: key)
		}
		return buckets
	}

	/// Estimates JSON character count in-place using O(1) UTF-8 byte lengths without allocating pretty-printed strings.
	private static func jsonCharCount(_ value: JSONValue) -> Int {
		switch value {
		case .null:
			4
		case .bool(let flag):
			flag ? 4 : 5
		case .number:
			6
		case .string(let text):
			text.utf8.count + 2
		case .array(let items):
			2 + items.reduce(0) { $0 + jsonCharCount($1) + 2 }
		case .object(let entries):
			2 + entries.reduce(0) { $0 + $1.key.utf8.count + 4 + jsonCharCount($1.value) + 2 }
		}
	}

	static func recentWindow(from messages: [UIMessage]) -> [UIMessage] {
		guard let lastSummary = messages.lastIndex(where: { $0.id.hasPrefix(ChatSession.summaryPrefix) }) else {
			return messages
		}
		return Array(messages[(lastSummary + 1)...])
	}
}

/// Compact context-window ring + popover showing estimated token usage, model capacity, and auto-compact threshold.
struct ContextUsageButton: View, Equatable {
	let usedTokens: Int
	let maxTokens: Int
	let modelLabel: String?
	let compactAfterTokens: Int?
	@State private var isPresented = false

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.usedTokens == rhs.usedTokens
			&& lhs.maxTokens == rhs.maxTokens
			&& lhs.modelLabel == rhs.modelLabel
			&& lhs.compactAfterTokens == rhs.compactAfterTokens
	}

	private var fraction: Double {
		guard maxTokens > 0 else { return 0 }
		return min(1, Double(usedTokens) / Double(maxTokens))
	}

	private var percentText: String {
		fraction.formatted(.percent.precision(.fractionLength(0...1)))
	}

	var body: some View {
		Button {
			isPresented.toggle()
		} label: {
			adaptiveLabel
		}
		.buttonStyle(.plain)
		.accessibilityLabel("Context window usage: \(percentText)")
		.accessibilityHint("Shows estimated token usage, model capacity, and auto-compact threshold.")
		.accessibilityIdentifier("contextUsageButton")
		.help("Context window usage")
		.popover(isPresented: $isPresented) {
			VStack(alignment: .leading, spacing: HareSpacing.sm) {
				HStack {
					Text(percentText)
						.font(HareTypography.subheadline.weight(.semibold))
					Spacer()
					Text("\(usedTokens.formatted(.number.notation(.compactName))) / \(maxTokens.formatted(.number.notation(.compactName)))")
						.font(HareTypography.caption.monospacedDigit())
						.foregroundStyle(.secondary)
				}
				ProgressView(value: fraction)
					.tint(fraction > 0.85 ? HareColors.warning : HareColors.accent)
					.accessibilityLabel("Context window usage")
					.accessibilityValue("\(percentText), \(usedTokens) of \(maxTokens) tokens")

				if modelLabel != nil || compactAfterTokens != nil {
					Divider()
					VStack(alignment: .leading, spacing: HareSpacing.xs) {
						if let modelLabel {
							LabeledContent("Model", value: modelLabel)
								.font(HareTypography.caption)
						}
						if let compactAfterTokens {
							LabeledContent("Auto-compact", value: compactAfterTokens.formatted(.number.notation(.compactName)))
								.font(HareTypography.caption)
						}
					}
				}
			}
			.padding(HareSpacing.md)
			.frame(minWidth: 220)
		}
	}

	@ViewBuilder
	private var adaptiveLabel: some View {
		#if os(iOS) && compiler(>=6.4) && canImport(SwiftUI, _version: 8.0.85)
			if #available(iOS 27.1, *) {
				ContextUsageAdaptiveLabel(fraction: fraction, percentText: percentText)
			} else {
				ContextUsageLabel(fraction: fraction, percentText: percentText, compact: false)
			}
		#else
			ContextUsageLabel(fraction: fraction, percentText: percentText, compact: false)
		#endif
	}
}

#if os(iOS) && compiler(>=6.4) && canImport(SwiftUI, _version: 8.0.85)
	@available(iOS 27.1, *)
	private struct ContextUsageAdaptiveLabel: View {
		let fraction: Double
		let percentText: String
		@Environment(\.toolbarVerticalEdge) private var toolbarVerticalEdge

		var body: some View {
			// When a vertical bar is supported, drop the horizontal percentage label so the ring fits cleanly
			// alongside symbol controls; VoiceOver and the popover still report the exact percentage.
			ContextUsageLabel(fraction: fraction, percentText: percentText, compact: toolbarVerticalEdge != nil)
		}
	}
#endif

private struct ContextUsageLabel: View {
	let fraction: Double
	let percentText: String
	let compact: Bool

	private var ringSize: CGFloat { compact ? 20 : 16 }

	var body: some View {
		HStack(spacing: 5) {
			ZStack {
				Circle()
					.stroke(.quaternary, lineWidth: 2)
				Circle()
					.trim(from: 0, to: fraction)
					.stroke(fraction > 0.85 ? HareColors.warning : HareColors.accent, style: StrokeStyle(lineWidth: 2, lineCap: .round))
					.rotationEffect(.degrees(-90))
			}
			.frame(width: ringSize, height: ringSize)
			.accessibilityHidden(true)
			if !compact {
				Text(percentText)
					.font(HareTypography.caption.monospacedDigit())
					.foregroundStyle(.secondary)
			}
		}
		.padding(.horizontal, compact ? HareSpacing.xs : 6)
		.padding(.vertical, HareSpacing.xs)
		.contentShape(Rectangle())
	}
}
