import Foundation
import HareKit
import HareUI
import SwiftUI

struct IdentifiedPart: Identifiable, Equatable {
	let id: String
	let part: UIPart
}

extension UIMessage {
	var identifiedParts: [IdentifiedPart] {
		var toolCounts: [String: Int] = [:]
		return uiParts.enumerated().map { index, part in
			let partID: String
			switch part {
			case .tool(let tool):
				let seen = toolCounts[tool.toolCallId, default: 0]
				toolCounts[tool.toolCallId] = seen + 1
				partID = seen == 0 ? "\(id)-tool-\(tool.toolCallId)" : "\(id)-tool-\(tool.toolCallId)-\(seen)"
			default:
				partID = "\(id)-part-\(index)-\(part.kindKey)"
			}
			return IdentifiedPart(id: partID, part: part)
		}
	}

	fileprivate static func isGroupableSourceURL(_ rawURL: String?) -> Bool {
		guard let trimmed = rawURL?.trimmingCharacters(in: .whitespacesAndNewlines),
			let url = URL(string: trimmed),
			let scheme = url.scheme?.lowercased(),
			scheme == "http" || scheme == "https",
			url.host != nil
		else {
			return false
		}
		return true
	}

	/// Valid source parts eligible for grouped `HareAISourcesDisclosure` rendering.
	var validSourceParts: [UIPart] {
		uiParts.filter { part in
			guard case .source(let rawURL, _) = part else { return false }
			return Self.isGroupableSourceURL(rawURL)
		}
	}

	/// Message content in display order: runs of reasoning and already-answered tool parts collapse into one compact
	/// activity group; anything waiting for approval stays a standalone, expanded tool card.
	var displayItems: [MessageDisplayItem] {
		var items: [MessageDisplayItem] = []
		var activity: [IdentifiedPart] = []

		func flushActivity() {
			guard !activity.isEmpty else { return }
			items.append(.activity(ActivityGroup(items: activity)))
			activity.removeAll()
		}

		for item in identifiedParts {
			// Step boundaries render nothing, so they do not break an activity run.
			if case .stepStart = item.part { continue }
			if Self.isCollapsibleActivity(item.part) {
				activity.append(item)
			} else {
				flushActivity()
				items.append(.part(item))
			}
		}
		flushActivity()
		return items
	}

	private static func isCollapsibleActivity(_ part: UIPart) -> Bool {
		switch part {
		case .reasoning:
			true
		case .tool(let tool):
			!tool.needsApproval && !tool.isPausedCodeRun
		default:
			false
		}
	}
}

extension UIPart {
	fileprivate var kindKey: String {
		switch self {
		case .text: "text"
		case .reasoning: "reasoning"
		case .tool: "tool"
		case .stepStart: "stepStart"
		case .data(let name, _): "data-\(name)"
		case .file: "file"
		case .source: "source"
		case .unknown(let type, _): "unknown-\(type)"
		}
	}
}

enum MessageDisplayItem: Identifiable {
	case part(IdentifiedPart)
	case activity(ActivityGroup)

	var id: String {
		switch self {
		case .part(let item): item.id
		case .activity(let group): group.id
		}
	}
}

/// A run of consecutive reasoning and non-approval tool parts rendered as one collapsed pill.
struct ActivityGroup: Identifiable, Equatable {
	let id: String
	let items: [IdentifiedPart]
	let reasoningCount: Int
	let toolCount: Int
	let hasStreamingReasoning: Bool

	init(items: [IdentifiedPart]) {
		self.items = items
		// Keyed on the first part so the pill keeps its identity while more activity streams in.
		self.id = "activity-\(items.first?.id ?? "empty")"
		var reasoning = 0
		var tools = 0
		var streamingReasoning = false
		for item in items {
			switch item.part {
			case .reasoning(_, let streaming):
				reasoning += 1
				if streaming { streamingReasoning = true }
			case .tool:
				tools += 1
			default:
				break
			}
		}
		self.reasoningCount = reasoning
		self.toolCount = tools
		self.hasStreamingReasoning = streamingReasoning
	}

	var hasTools: Bool { toolCount > 0 }

	var symbolName: String {
		if hasStreamingReasoning {
			"hourglass"
		} else if hasTools {
			"wrench.and.screwdriver"
		} else {
			"sparkles"
		}
	}

	var title: String {
		let reasoningTitle = reasoningCount > 0 ? (hasStreamingReasoning ? "Thinking" : "Reasoning") : nil
		let toolTitle: String? = toolCount > 0 ? "\(toolCount) \(toolCount == 1 ? "tool" : "tools")" : nil
		return switch (reasoningTitle, toolTitle) {
		case (let reasoning?, let tools?):
			"\(reasoning) · \(tools)"
		case (let reasoning?, nil):
			reasoning
		case (nil, let tools?):
			tools
		case (nil, nil):
			"Activity"
		}
	}

	/// Alternating columns for the two-column activity card reflow.
	func cardColumn(for item: IdentifiedPart) -> Int? {
		guard let index = items.firstIndex(where: { $0.id == item.id }) else { return nil }
		return index % 2
	}
}

enum ReportState: Equatable {
	case idle
	case reporting
	case reported
	case failed(String)
}

/// Asks for a new answer to the last question.
struct RetryAction {
	let isEnabled: Bool
	let run: () -> Void
}

struct ChatThinkingRow: View, Equatable {
	let color: PersonaColor
	let state: PersonaState

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.color == rhs.color && lhs.state == rhs.state
	}

	private var line: String {
		switch state {
		case .tool: "Working…"
		case .speaking: "Replying…"
		default: "Thinking…"
		}
	}

	var body: some View {
		HStack(spacing: HareSpacing.sm) {
			ActivityOrb(color: color, state: state)
			Text(line)
				.font(HareTypography.callout)
				.foregroundStyle(.secondary)
			Spacer(minLength: 0)
		}
		.accessibilityElement(children: .combine)
		.accessibilityIdentifier("chatActivity")
	}
}

/// Why the reply under it failed, with Retry when it is the newest message.
struct ReplyFailureView: View {
	let message: String
	let retry: RetryAction?

	var body: some View {
		VStack(alignment: .leading, spacing: HareSpacing.sm) {
			HareInlineErrorView(message)
			if let retry {
				Button("Retry", systemImage: "arrow.clockwise", action: retry.run)
					.buttonStyle(.borderless)
					.disabled(!retry.isEnabled)
			}
		}
		.font(HareTypography.callout)
		.frame(maxWidth: .infinity, alignment: .leading)
	}
}

struct MessageRow: View, Equatable {
	let message: UIMessage
	let time: Date?
	let queued: Bool
	let streaming: Bool
	/// Why the turn that stopped at this message failed.
	let failure: String?
	/// Set on the newest message only.
	let retry: RetryAction?
	let speechReader: SpeechReader
	let onCancel: () -> Void
	var onSteer: (() -> Void)? = nil
	let onReport: () async throws -> Void
	@Environment(\.accessibilityReduceMotion) private var reduceMotion
	@State private var reportState: ReportState = .idle
	@State private var showsTimestamp = false
	@State private var copyFeedbackCount = 0

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.message == rhs.message
			&& lhs.time == rhs.time
			&& lhs.queued == rhs.queued
			&& lhs.streaming == rhs.streaming
			&& lhs.failure == rhs.failure
			&& lhs.retry?.isEnabled == rhs.retry?.isEnabled
			&& lhs.speechReader === rhs.speechReader
	}

	private var isUser: Bool { message.role == .user }

	var body: some View {
		VStack(alignment: .leading, spacing: HareSpacing.sm) {
			bubble
			if let failure {
				ReplyFailureView(message: failure, retry: retry)
			}
		}
	}

	@ViewBuilder private var bubble: some View {
		if xprobe("XNoMenu") { bubbleCore } else { bubbleWithMenu }
	}

	private var bubbleCore: some View {
		Group {
			if isUser, xprobe("XNoBubble") {
				messageContent.frame(maxWidth: .infinity, alignment: .leading)
			} else if isUser {
				HStack {
					Spacer(minLength: 48)
					messageContent
						.padding(HareSpacing.md)
						.background(
							HareColors.accent.opacity(0.14),
							in: RoundedRectangle(cornerRadius: HareRadius.lg, style: .continuous)
						)
						.overlay(
							RoundedRectangle(cornerRadius: HareRadius.lg, style: .continuous)
								.strokeBorder(HareColors.accent.opacity(0.22))
						)
				}
			} else {
				messageContent
					.frame(maxWidth: .infinity, alignment: .leading)
					.padding(.vertical, HareSpacing.xs)
					.contentShape(Rectangle())
			}
		}
	}

	private var bubbleWithMenu: some View {
		bubbleCore
		.contextMenu {
			Button("Copy", systemImage: "doc.on.doc") {
				Pasteboard.copy(message.text)
				copyFeedbackCount += 1
			}
			.disabled(message.text.isEmpty)
			if !isUser, !message.text.isEmpty {
				let isSpeaking = speechReader.speakingMessageID == message.id
				Button(isSpeaking ? "Stop Reading" : "Read Aloud", systemImage: isSpeaking ? "stop.fill" : "speaker.wave.2") {
					speechReader.toggle(messageID: message.id, text: message.text)
				}
			}
			if let retry, retry.isEnabled {
				Button("Retry", systemImage: "arrow.clockwise", action: retry.run)
			}
			if time != nil {
				Button(showsTimestamp ? "Hide Timestamp" : "Show Timestamp", systemImage: "clock") {
					showsTimestamp.toggle()
				}
			}
			Button {
				report()
			} label: {
				Label(reportTitle, systemImage: reportIcon)
			}
			.disabled(reportState == .reporting || reportState == .reported)
			.accessibilityLabel(reportAccessibilityLabel)
		}
		.hareSensoryFeedback(.selection, trigger: copyFeedbackCount)
		.sensoryFeedback(trigger: reportState) { _, newState in
			switch newState {
			case .reported: .success
			case .failed: .error
			case .idle, .reporting: nil
			}
		}
	}

	private var messageContent: some View {
		VStack(alignment: .leading, spacing: 6) {
			if streaming || (showsTimestamp && time != nil) {
				HStack(spacing: 6) {
					if streaming {
						HStack(spacing: HareSpacing.xs) {
							Image(systemName: "ellipsis")
								.symbolEffect(.variableColor.iterative, isActive: !reduceMotion)
								.foregroundStyle(.secondary)
								.accessibilityHidden(true)
							Text("Replying")
								.font(HareTypography.caption2)
								.foregroundStyle(.secondary)
						}
						.accessibilityLabel("Replying")
					}
					if showsTimestamp, let time {
						Text(time, format: .dateTime.hour().minute())
							.font(HareTypography.caption2)
							.foregroundStyle(.secondary)
					}
				}
			}

			if message.id.hasPrefix(ChatSession.summaryPrefix) {
				DisclosureGroup("Earlier conversation, summarized") {
					Text(message.text)
				}
			} else {
				let groupedSources = message.validSourceParts
				let groupsSources = groupedSources.count >= 2
				ForEach(message.displayItems) { item in
					switch item {
					case .part(let partItem):
						if groupsSources, case .source(let rawURL, _) = partItem.part,
							UIMessage.isGroupableSourceURL(rawURL)
						{
							EmptyView()
						} else {
							PartView(part: partItem.part)
								.equatable()
						}
					case .activity(let group):
						ActivityGroupRow(group: group)
							.equatable()
					}
				}
				if groupsSources {
					HareAISourcesDisclosure(parts: groupedSources)
						.equatable()
				}
			}

			if queued {
				HStack(spacing: HareSpacing.sm) {
					Label("Queued", systemImage: "clock")
						.font(HareTypography.caption)
						.foregroundStyle(.secondary)
					if let onSteer {
						Button("Steer Now", action: onSteer)
							.buttonStyle(.borderless)
							.font(HareTypography.caption)
							.accessibilityLabel("Steer Now")
							.accessibilityHint("Stops the active reply and sends this message now")
					}
					Button("Cancel", role: .cancel, action: onCancel)
						.buttonStyle(.borderless)
						.font(HareTypography.caption)
						.accessibilityHint("Removes this queued message")
						.accessibilityLabel("Cancel Queued Message")
				}
			}

			switch reportState {
			case .reporting:
				Label("Reporting message…", systemImage: "hourglass")
					.font(.caption)
					.foregroundStyle(.secondary)
					.accessibilityLabel("Reporting message")
			case .reported:
				Label("Message reported. Thank you.", systemImage: "checkmark.circle")
					.font(.caption)
					.foregroundStyle(.secondary)
					.accessibilityLabel("Message reported")
			case .failed(let error):
				Label("Could not report message: \(error)", systemImage: "exclamationmark.triangle")
					.font(.caption)
					.foregroundStyle(.red)
					.accessibilityLabel("Could not report message: \(error)")
			case .idle:
				EmptyView()
			}
		}
	}

	private var reportTitle: String {
		switch reportState {
		case .reporting: "Reporting…"
		case .reported: "Message Reported"
		case .failed, .idle: "Report Message"
		}
	}

	private var reportIcon: String {
		switch reportState {
		case .reporting: "hourglass"
		case .reported: "checkmark.circle"
		case .failed, .idle: "flag"
		}
	}

	private var reportAccessibilityLabel: String {
		switch reportState {
		case .reporting: "Reporting message"
		case .reported: "Message reported"
		case .failed, .idle: "Report Message"
		}
	}

	private func report() {
		guard reportState != .reporting, reportState != .reported else { return }
		reportState = .reporting
		Task {
			do {
				try await onReport()
				reportState = .reported
				AccessibilityNotification.Announcement("Message reported. Thank you.").post()
			} catch {
				reportState = .failed(error.localizedDescription)
				AccessibilityNotification.Announcement("Could not report message. \(error.localizedDescription)").post()
			}
		}
	}
}

/// Compact, collapsed-by-default pill for a run of thinking and tool activity.

enum Pasteboard {
	static func copy(_ text: String) {
		#if os(macOS)
			NSPasteboard.general.clearContents()
			NSPasteboard.general.setString(text, forType: .string)
		#else
			UIPasteboard.general.string = text
		#endif
	}
}

#Preview {
	let model = AppModel(client: StubHareClient(signedIn: true))
	return NavigationStack {
		ChatView(agent: StubHareClient.sampleAgents["org_personal"]![0])
	}
	.environment(model)
	.task { await model.restore() }
}
