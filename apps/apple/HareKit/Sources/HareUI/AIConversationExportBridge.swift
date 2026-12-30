import AIElementsSwift
import Foundation
import HareKit
import SwiftUI

#if !os(watchOS) && !os(tvOS)
/// Maps a `HareKit.UIMessage.Role` onto `AIElementsSwift.AIConversationExportRole`.
public func hareExportRole(for role: UIMessage.Role) -> AIConversationExportRole {
	switch role {
	case .user: .user
	case .assistant: .assistant
	case .system: .system
	}
}

/// Converts a Hare conversation transcript into exportable `AIConversationExportMessage` values,
/// preserving timestamps, labelling compaction summaries, and summarizing tool-only turns.
public func hareExportMessages(
	from messages: [UIMessage],
	times: [String: Date] = [:]
) -> [AIConversationExportMessage] {
	var exported: [AIConversationExportMessage] = []
	exported.reserveCapacity(messages.count)
	for message in messages {
		let isSummary = message.id.hasPrefix(ChatSession.summaryPrefix)
		let trimmedText = message.text.trimmingCharacters(in: .whitespacesAndNewlines)
		let bodyText: String
		if !trimmedText.isEmpty {
			bodyText = trimmedText
		} else {
			let toolTitles = message.uiParts.compactMap { part -> String? in
				if case .tool(let tool) = part {
					return UIPart.toolTitle(tool.name)
				}
				return nil
			}
			guard !toolTitles.isEmpty else { continue }
			bodyText = "Tools used: \(toolTitles.joined(separator: ", "))"
		}
		exported.append(
			AIConversationExportMessage(
				id: message.id,
				role: hareExportRole(for: message.role),
				text: bodyText,
				timestamp: times[message.id],
				title: isSummary ? "Conversation Summary" : nil
			)
		)
	}
	return exported
}

/// Bridges a Hare conversation transcript onto `AIElementsSwift.AIConversationExportSheet`
/// with Hare theme tokens, format switching (Markdown / JSON / Transcript), Copy, and Share.
public struct HareAIConversationExportSheet: View {
	private let messages: [AIConversationExportMessage]
	private let title: String?
	private let onDismiss: (() -> Void)?

	public init(
		messages: [UIMessage],
		times: [String: Date] = [:],
		title: String? = nil,
		onDismiss: (() -> Void)? = nil
	) {
		self.messages = hareExportMessages(from: messages, times: times)
		self.title = title
		self.onDismiss = onDismiss
	}

	public var body: some View {
		AIConversationExportSheet(
			messages: messages,
			title: title,
			onDismiss: onDismiss
		)
		.hareAIElementsTheme()
	}
}
#endif
