import Foundation
import HareKit
import SwiftUI

/// An agent's run state as one line: an icon that moves while the agent works, and its title.
struct RunStateLabel: View, Equatable {
	let state: AgentRunState
	@Environment(\.accessibilityReduceMotion) private var reduceMotion

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.state == rhs.state
	}

	var body: some View {
		Label {
			Text(state.title)
		} icon: {
			Image(systemName: state.systemImage)
				.symbolEffect(.pulse, isActive: state.isWorking && !reduceMotion)
				.foregroundStyle(tint)
		}
		.accessibilityElement(children: .combine)
	}

	private var tint: Color {
		switch state {
		case .working: .accentColor
		case .needsApproval, .unreachable: .orange
		case .failed: .red
		case .idle: .green
		case .connecting, .awaitingReply: .secondary
		}
	}
}

private final class CachedInlineMarkdown: NSObject, @unchecked Sendable {
	let value: AttributedString

	init(_ value: AttributedString) {
		self.value = value
	}
}

/// Bounded, thread-safe inline markdown cache for Watch and TV transcript rows and card previews.
private final class InlineMarkdownCache: @unchecked Sendable {
	static let shared = InlineMarkdownCache()
	private static let maxCachedUTF8Length = 4096

	private let cache: NSCache<NSString, CachedInlineMarkdown> = {
		let cache = NSCache<NSString, CachedInlineMarkdown>()
		cache.countLimit = 512
		return cache
	}()

	func attributedString(for source: String) -> AttributedString {
		let key = source as NSString
		if let cached = cache.object(forKey: key) {
			return cached.value
		}
		let parsed = (try? AttributedString(
			markdown: source, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
			?? AttributedString(source)
		if source.utf8.count <= Self.maxCachedUTF8Length {
			cache.setObject(CachedInlineMarkdown(parsed), forKey: key)
		}
		return parsed
	}
}

extension AttributedString {
	/// Inline markdown with its line breaks kept, or the source when it doesn't parse.
	init(inlineMarkdown source: String) {
		self = InlineMarkdownCache.shared.attributedString(for: source)
	}
}
