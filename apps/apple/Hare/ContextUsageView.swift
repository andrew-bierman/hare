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
		case .number, .largeInteger:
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
