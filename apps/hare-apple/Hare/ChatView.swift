import Accessibility
import HareKit
import SwiftUI

/// Persisted acknowledgement for the third-party AI data-sharing notice.
enum AIDataSharingConsent {
	/// UserDefaults/@AppStorage key set only after the member explicitly agrees.
	static let acknowledgedKey = "HareAIDataSharingAcknowledged"
}

/// The thread with an agent: messages rendered from `UIMessage` parts, streaming, send while busy with
/// queued messages, stop, retry, copy, timestamps and the history pager. Stock SwiftUI only.
struct ChatView: View {
	let agent: Agent
	@Environment(AppModel.self) private var model
	#if os(iOS)
		@Environment(\.horizontalSizeClass) private var sizeClass
	#endif
	@State private var session: ChatSession?
	@State private var noOrganization = false
	/// Debug screenshots: `-HareShowSettings YES` opens the settings inspector.
	@State private var showsSettings = UserDefaults.standard.bool(forKey: "HareShowSettings")
	/// Only gates first use, and stays set once the member agrees.
	@AppStorage(AIDataSharingConsent.acknowledgedKey) private var aiConsentAcknowledged = false
	@State private var showsAIConsent = false
	@State private var didOfferAIConsent = false

	var body: some View {
		#if os(iOS)
			if sizeClass == .compact {
				// A sheet, not an inspector: on iOS a compact inspector is always
				// installed and can hang the navigation transition.
				consentPresentingContent
					.sheet(isPresented: $showsSettings) {
						AgentSettingsView(agent: agent, session: session) { showsSettings = false }
					}
			} else {
				consentPresentingContent
					.inspector(isPresented: $showsSettings) {
						AgentSettingsView(agent: agent, session: session) { showsSettings = false }
							.inspectorColumnWidth(min: 320, ideal: 380, max: 520)
					}
			}
		#else
			consentPresentingContent
				.inspector(isPresented: $showsSettings) {
					AgentSettingsView(agent: agent, session: session) { showsSettings = false }
						.inspectorColumnWidth(min: 320, ideal: 380, max: 520)
				}
		#endif
	}

	private var consentPresentingContent: some View {
		chatContent
			.sheet(isPresented: $showsAIConsent) {
				AIDataSharingConsentSheet(
					privacyURL: model.webURL.appending(path: "privacy"),
					onAccept: {
						aiConsentAcknowledged = true
						showsAIConsent = false
					},
					onDecline: { showsAIConsent = false }
				)
			}
	}

	private var chatContent: some View {
		Group {
			if let session {
				VStack(spacing: 0) {
					if !aiConsentAcknowledged {
						AIDataSharingDisabledBanner { showsAIConsent = true }
					}
					McpConnectionsNotice(session: session)
					ChatThread(session: session, agent: agent, aiConsentAcknowledged: aiConsentAcknowledged)
				}
			} else if noOrganization {
				ContentUnavailableView(
					"No Organization Selected", systemImage: "building.2",
					description: Text("Select an organization to open this agent.")
				)
			} else {
				ProgressView()
					.frame(maxWidth: .infinity, maxHeight: .infinity)
			}
		}
		.navigationTitle(agent.name)
		#if os(iOS)
			.navigationBarTitleDisplayMode(.inline)
		#endif
		.toolbar {
			ToolbarItem(placement: .primaryAction) {
				Button("Settings", systemImage: "gearshape") { showsSettings.toggle() }
					.keyboardShortcut("i", modifiers: [.command, .option])
					.help("Agent Settings")
			}
		}
		.task(id: agent.id) {
			let session = model.chatSession(for: agent)
			if let session {
				noOrganization = false
				self.session = session
				offerAIConsentIfNeeded()
				await session.run()
			} else {
				noOrganization = true
			}
		}
	}

	/// Offers the first-use AI data-sharing notice before anything can be sent.
	private func offerAIConsentIfNeeded() {
		guard !aiConsentAcknowledged, !didOfferAIConsent else { return }
		didOfferAIConsent = true
		showsAIConsent = true
	}
}

/// First-use consent before chat messages or voice audio go to third-party AI providers.
private struct AIDataSharingConsentSheet: View {
	let privacyURL: URL
	let onAccept: () -> Void
	let onDecline: () -> Void

	var body: some View {
		NavigationStack {
			List {
				Section {
					Label("AI Data Sharing", systemImage: "sparkles")
						.font(.headline)
					Text("To answer your messages and run voice calls, Hare sends the messages you type, the audio of your voice calls, and the conversation context to third-party AI providers that process them to generate replies and speech.")
					Text("Those providers handle your data under their own terms and privacy policies, which Hare does not control.")
						.foregroundStyle(.secondary)
					Link("Privacy Policy", destination: privacyURL)
				} footer: {
					Text("Chat sending and voice calls stay off until you explicitly agree.")
				}
				Section {
					Button("Agree and Continue") { onAccept() }
						.buttonStyle(.borderedProminent)
					Button("Not Now", role: .cancel) { onDecline() }
				}
			}
			.navigationTitle("AI Data Sharing")
		}
		#if os(iOS)
			.presentationDetents([.medium, .large])
		#endif
	}
}

/// Keeps chat and voice visibly off after a decline, with a way to reconsider.
private struct AIDataSharingDisabledBanner: View {
	let onReview: () -> Void

	var body: some View {
		HStack(alignment: .firstTextBaseline, spacing: 8) {
			Image(systemName: "hand.raised")
			VStack(alignment: .leading, spacing: 2) {
				Text("Chat and voice are off")
					.font(.callout.weight(.semibold))
				Text("Agree to AI data sharing to send messages or start calls.")
					.font(.caption)
					.foregroundStyle(.secondary)
			}
			Spacer(minLength: 8)
			Button("Review", action: onReview)
		}
		.padding(.horizontal)
		.padding(.vertical, 8)
		.frame(maxWidth: .infinity, alignment: .leading)
		.background(.bar)
	}
}

/// One line per configured MCP server this member still has to act on: sign in, retry a failed
/// connection, or fix a refused URL. Nothing while every server is connected or still connecting.
/// The sign-in opens in the browser; the agent's MCP broadcast removes the row once it finishes.
private struct McpConnectionsNotice: View {
	let session: ChatSession
	@Environment(\.openURL) private var openURL
	@State private var busyServer: String?

	private var needing: [McpServerStatus] {
		session.mcpServers.filter(\.needsAction)
	}

	var body: some View {
		if !needing.isEmpty {
			VStack(alignment: .leading, spacing: 8) {
				Label(
					needing.count == 1
						? "One connected app needs you"
						: "\(needing.count) connected apps need you",
					systemImage: "powerplug"
				)
				.font(.callout.weight(.semibold))
				ForEach(needing, id: \.name) { status in
					HStack(alignment: .firstTextBaseline, spacing: 8) {
						VStack(alignment: .leading, spacing: 2) {
							Text(status.name)
								.font(.callout.weight(.medium))
							Text(mcpStateText(status))
								.font(.caption)
								.foregroundStyle(.secondary)
						}
						Spacer(minLength: 8)
						control(for: status)
					}
					.padding(.horizontal, 10)
					.padding(.vertical, 8)
					.background(.background.secondary, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
					.overlay(
						RoundedRectangle(cornerRadius: 10, style: .continuous)
							.strokeBorder(.separator.opacity(0.35))
					)
				}
			}
			.padding(.horizontal)
			.padding(.vertical, 8)
			.frame(maxWidth: .infinity, alignment: .leading)
			.background(.bar)
		}
	}

	@ViewBuilder
	private func control(for status: McpServerStatus) -> some View {
		switch status.state {
		case .authenticating:
			Button("Connect", systemImage: "link") {
				openAuthURL(status.authUrl)
			}
			.buttonStyle(.borderedProminent)
			.controlSize(.small)
			.disabled(mcpHTTPSURL(status.authUrl) == nil)
			.accessibilityLabel("Connect \(status.name)")
			.accessibilityIdentifier("mcpNotice.\(status.name).connect")
		case .failed:
			Button("Retry", systemImage: "arrow.clockwise") {
				reconnect(status)
			}
			.buttonStyle(.bordered)
			.controlSize(.small)
			.disabled(busyServer == status.name)
			.accessibilityLabel("Retry \(status.name)")
			.accessibilityIdentifier("mcpNotice.\(status.name).retry")
		case .rejected:
			StatusBadge(text: "Refused", tint: .red)
		case .connecting, .connected, .discovering, .ready:
			StatusBadge(text: "Connecting", tint: .secondary)
		}
	}

	private func openAuthURL(_ raw: String?) {
		guard let url = mcpHTTPSURL(raw) else { return }
		_ = openURL(url)
	}

	private func reconnect(_ status: McpServerStatus) {
		guard busyServer == nil else { return }
		busyServer = status.name
		Task {
			await session.connectMcpServer(name: status.name)
			busyServer = nil
		}
	}
}

/// Why a server is not usable yet, in the member's words; provider text stays plain text.
private func mcpStateText(_ status: McpServerStatus) -> String {
	switch status.state {
	case .authenticating:
		"Needs sign-in. Its tools stay hidden until you connect."
	case .failed:
		if let error = status.error, !error.isEmpty { "Failed: \(error)" } else { "Failed to connect." }
	case .rejected:
		if let error = status.error, !error.isEmpty { "Refused: \(error)" } else { "Hare refuses this server URL." }
	case .connecting, .connected, .discovering, .ready:
		status.error ?? status.url
	}
}

/// Only an https sign-in URL is ever opened.
private func mcpHTTPSURL(_ raw: String?) -> URL? {
	guard let raw, let url = URL(string: raw), url.scheme?.lowercased() == "https", url.host != nil else {
		return nil
	}
	return url
}

private struct ChatThread: View {
	@Bindable var session: ChatSession
	let agent: Agent
	let aiConsentAcknowledged: Bool
	@Environment(AppModel.self) private var model
	/// Whether the thread keeps up with the reply: on at the bottom, off once the member scrolls up.
	@State private var following = true
	@State private var isNearBottom = true
	@State private var scrollPosition = ScrollPosition(idType: String.self)
	private var agentName: String { agent.name }

	var body: some View {
		let shown = session.shown
		ScrollView {
			LazyVStack(spacing: 12) {
				if session.hasOlder, !shown.isEmpty {
					Button {
						Task { await session.loadOlder() }
					} label: {
						if session.isLoadingOlder {
							HStack(spacing: 6) {
								ProgressView().controlSize(.small)
								Text("Loading Earlier Messages…")
							}
						} else {
							Text("Load Earlier Messages")
						}
					}
					.buttonStyle(.borderless)
					.font(.caption)
					.foregroundStyle(.secondary)
					.disabled(session.isLoadingOlder)
					.padding(.top, 8)
					.onAppear {
						if session.hasThread, !session.isLoadingOlder {
							Task { await session.loadOlder() }
						}
					}
				} else if !shown.isEmpty {
					Text("Start of the conversation")
						.font(.caption)
						.foregroundStyle(.secondary)
						.padding(.top, 8)
				}

				ForEach(shown) { message in
					MessageRow(
						message: message,
						time: session.times[message.id],
						queued: session.queuedIDs.contains(message.id),
						streaming: session.streaming?.id == message.id,
						onCancel: { Task { try? await session.cancelQueued(message.id) } },
						onReport: { try await model.reportMessage(conversationId: agent.id, messageId: message.id) }
					)
					.id(message.id)
				}
			}
			.padding(.horizontal)
			.padding(.bottom, 12)
			.scrollTargetLayout()
		}
		.scrollPosition($scrollPosition)
		.scrollDismissesKeyboard(.interactively)
		.onScrollPhaseChange { _, phase, _ in
			if phase == .tracking || phase == .interacting {
				following = false
			}
		}
		.onScrollGeometryChange(for: Bool.self) { geometry in
			geometry.contentSize.height - geometry.visibleRect.maxY < 80
		} action: { _, nearBottom in
			isNearBottom = nearBottom
			if nearBottom { following = true }
		}
		.onChange(of: session.streaming) { _, reply in
			if following, reply != nil {
				scrollPosition.scrollTo(edge: .bottom)
			}
		}
		.onChange(of: shown.last?.id) { previous, id in
			guard let id else { return }
			// The thread just loaded, or the member sent a message.
			if previous == nil || shown.last?.role == .user {
				following = true
			}
			if following {
				scrollPosition.scrollTo(id: id, anchor: .bottom)
			}
		}
		.overlay {
			if shown.isEmpty, session.status == .connected, session.hasThread, !session.isBusy {
				ContentUnavailableView(
					"Start Talking to \(agentName)", systemImage: "bubble.left.and.text.bubble.right",
					description: Text("Type a message below.")
				)
			} else if shown.isEmpty, session.status != .connected, let error = session.connectionError {
				Label("Can't reach the agent yet: \(error). Retrying…", systemImage: "wifi.exclamationmark")
					.font(.callout)
					.foregroundStyle(.secondary)
					.multilineTextAlignment(.center)
					.padding()
					.frame(maxWidth: .infinity, maxHeight: .infinity)
			} else if shown.isEmpty, !session.isBusy {
				ProgressView(session.status == .connected ? "Loading Thread…" : "Connecting…")
					.padding()
					.frame(maxWidth: .infinity, maxHeight: .infinity)
			}
		}
		.overlay(alignment: .bottomTrailing) {
			if !isNearBottom, !shown.isEmpty {
				Button {
					following = true
					withAnimation(.snappy(duration: 0.25)) {
						scrollPosition.scrollTo(edge: .bottom)
					}
				} label: {
					Image(systemName: "arrow.down")
						.font(.body.weight(.semibold))
						.frame(width: 36, height: 36)
				}
				.buttonStyle(.borderedProminent)
				.buttonBorderShape(.circle)
				.shadow(radius: 4, y: 2)
				.padding()
				.accessibilityLabel("Jump to bottom")
				.transition(.scale.combined(with: .opacity))
			}
		}
		.animation(.easeInOut(duration: 0.18), value: isNearBottom)
		.safeAreaInset(edge: .bottom) {
			VStack(spacing: 0) {
				StatusBanner(session: session, aiConsentAcknowledged: aiConsentAcknowledged)
				Composer(session: session, aiConsentAcknowledged: aiConsentAcknowledged)
			}
			.background(.bar)
		}
		.modifier(ChatAnnouncements(session: session, agentName: agentName))
		.environment(session)
		.toolbar {
			ToolbarItem {
				switch session.status {
				case .connected: EmptyView()
				case .connecting:
					ProgressView()
						.controlSize(.small)
						.accessibilityLabel("Connecting")
				case .reconnecting: Label("Reconnecting", systemImage: "wifi.exclamationmark")
				}
			}
			// Only agents with voice on (definition and org) take calls, and only after consent.
			if session.voiceEnabled {
				ToolbarItem {
					CallButton(agent: agent)
						.disabled(!aiConsentAcknowledged)
				}
			}
		}
	}
}

/// Non-scrolling status, error, and retry bar pinned above the composer.
private struct StatusBanner: View {
	let session: ChatSession
	let aiConsentAcknowledged: Bool

	var body: some View {
		if session.status == .reconnecting || session.errorText != nil || session.notice != nil || session.canRetry {
			VStack(alignment: .leading, spacing: 6) {
				if session.status == .reconnecting {
					Label("Reconnecting… You can keep typing.", systemImage: "wifi.exclamationmark")
						.font(.caption)
						.foregroundStyle(.secondary)
				}
				if let error = session.errorText {
					HStack(spacing: 8) {
						Label(error, systemImage: "exclamationmark.triangle.fill")
							.font(.callout)
							.foregroundStyle(.red)
							.frame(maxWidth: .infinity, alignment: .leading)
						if session.canRetry {
							Button("Retry", systemImage: "arrow.clockwise") {
								Task { await session.retry() }
							}
							.buttonStyle(.borderedProminent)
							.controlSize(.small)
							.disabled(!aiConsentAcknowledged)
						}
					}
				} else if session.canRetry {
					HStack {
						Spacer()
						Button("Retry", systemImage: "arrow.clockwise") {
							Task { await session.retry() }
						}
						.buttonStyle(.borderedProminent)
						.controlSize(.small)
						.disabled(!aiConsentAcknowledged)
					}
				}
				if let notice = session.notice {
					Label(notice, systemImage: "exclamationmark.circle")
						.font(.caption)
						.foregroundStyle(.secondary)
				}
			}
			.padding(.horizontal)
			.padding(.top, 8)
		}
	}
}

/// Tells VoiceOver what changes without the focus moving: finished replies, failures and the connection.
private struct ChatAnnouncements: ViewModifier {
	let session: ChatSession
	let agentName: String

	func body(content: Content) -> some View {
		content
			.onChange(of: session.streaming?.id) { ended, _ in announceReply(ended) }
			.onChange(of: session.errorText) { _, error in announce(error) }
			.onChange(of: session.notice) { _, notice in announce(notice) }
			.onChange(of: session.status) { previous, status in
				if status == .reconnecting {
					announce("Connection lost. Reconnecting.")
				} else if previous == .reconnecting, status == .connected {
					announce("Connected")
				}
			}
	}

	/// Reads a finished reply, once and not chunk by chunk. A long one is only announced.
	private func announceReply(_ id: String?) {
		guard let id, let text = session.shown.first(where: { $0.id == id })?.text, !text.isEmpty else { return }
		announce(text.count > 500 ? "\(agentName) replied." : "\(agentName): \(text)")
	}

	private func announce(_ text: String?) {
		if let text { AccessibilityNotification.Announcement(text).post() }
	}
}

private struct Composer: View {
	@Bindable var session: ChatSession
	let aiConsentAcknowledged: Bool
	@FocusState private var isFocused: Bool

	private var canSend: Bool {
		aiConsentAcknowledged
			&& !session.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
			&& session.status == .connected
	}

	var body: some View {
		HStack(alignment: .bottom, spacing: 8) {
			TextField("Message", text: $session.draft, axis: .vertical)
				.lineLimit(1...8)
				.textFieldStyle(.plain)
				.focused($isFocused)
				.padding(.vertical, 6)
				.padding(.leading, 6)
				.onSubmit(send)
				.onKeyPress(keys: [.return], phases: .down) { press in
					if press.modifiers.contains(.shift) {
						return .ignored
					}
					guard canSend else { return .handled }
					send()
					return .handled
				}

			if session.isBusy {
				Button {
					Task { await session.stop() }
				} label: {
					Image(systemName: "stop.circle.fill")
						.font(.title2)
						.foregroundStyle(.red)
						.frame(minWidth: 32, minHeight: 32)
				}
				.buttonStyle(.plain)
				.keyboardShortcut(.escape, modifiers: [])
				.disabled(session.status != .connected)
				.accessibilityLabel("Stop")
				.help("Stop generating")
			}

			// Sending while a reply runs queues the message.
			Button(action: send) {
				Image(systemName: "arrow.up.circle.fill")
					.font(.title2)
					.foregroundStyle(canSend ? Color.accentColor : Color.secondary.opacity(0.4))
					.frame(minWidth: 32, minHeight: 32)
			}
			.buttonStyle(.plain)
			.disabled(!canSend)
			.accessibilityLabel("Send")
			.help(session.isBusy ? "Queue message" : "Send message")
		}
		.padding(.horizontal, 12)
		.padding(.vertical, 6)
		.background(.background.secondary, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
		.overlay(
			RoundedRectangle(cornerRadius: 20, style: .continuous)
				.strokeBorder(isFocused ? Color.accentColor.opacity(0.5) : Color.secondary.opacity(0.25))
		)
		.padding(.horizontal)
		.padding(.vertical, 10)
	}

	private func send() {
		guard canSend else { return }
		Task { await session.send() }
	}
}

private struct IdentifiedPart: Identifiable {
	let id: String
	let part: UIPart
}

extension UIMessage {
	fileprivate var identifiedParts: [IdentifiedPart] {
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

	/// Message content in display order: runs of reasoning and already-answered tool parts collapse into one compact
	/// activity group; anything waiting for approval stays a standalone, expanded tool card.
	fileprivate var displayItems: [MessageDisplayItem] {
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
			!tool.needsApproval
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

private enum MessageDisplayItem: Identifiable {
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
private struct ActivityGroup: Identifiable {
	let id: String
	let items: [IdentifiedPart]
	let reasoningCount: Int
	let toolCount: Int
	let hasStreamingReasoning: Bool

	init(items: [IdentifiedPart]) {
		self.items = items
		self.id = "activity-\(items.first?.id ?? UUID().uuidString)"
		self.reasoningCount = items.reduce(0) { count, item in
			if case .reasoning = item.part { return count + 1 }
			return count
		}
		self.toolCount = items.reduce(0) { count, item in
			if case .tool = item.part { return count + 1 }
			return count
		}
		self.hasStreamingReasoning = items.contains { item in
			if case .reasoning(_, let streaming) = item.part { return streaming }
			return false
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
}

private enum ReportState: Equatable {
	case idle
	case reporting
	case reported
	case failed(String)
}

private struct MessageRow: View {
	let message: UIMessage
	let time: Date?
	let queued: Bool
	let streaming: Bool
	let onCancel: () -> Void
	let onReport: () async throws -> Void
	@State private var reportState: ReportState = .idle
	@State private var showsTimestamp = false

	private var isUser: Bool { message.role == .user }

	var body: some View {
		Group {
			if isUser {
				HStack {
					Spacer(minLength: 48)
					messageContent
						.padding(12)
						.background(
							Color.accentColor.opacity(0.14),
							in: RoundedRectangle(cornerRadius: 16, style: .continuous)
						)
						.overlay(
							RoundedRectangle(cornerRadius: 16, style: .continuous)
								.strokeBorder(Color.accentColor.opacity(0.22))
						)
				}
			} else {
				messageContent
					.frame(maxWidth: .infinity, alignment: .leading)
					.padding(.vertical, 4)
					.contentShape(Rectangle())
			}
		}
		.contextMenu {
			Button("Copy", systemImage: "doc.on.doc") { Pasteboard.copy(message.text) }
				.disabled(message.text.isEmpty)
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
	}

	private var messageContent: some View {
		VStack(alignment: .leading, spacing: 6) {
			if streaming || (showsTimestamp && time != nil) {
				HStack(spacing: 6) {
					if streaming {
						HStack(spacing: 4) {
							ProgressView().controlSize(.mini)
							Text("Replying")
								.font(.caption2)
								.foregroundStyle(.secondary)
						}
						.accessibilityLabel("Replying")
					}
					if showsTimestamp, let time {
						Text(time, format: .dateTime.hour().minute())
							.font(.caption2)
							.foregroundStyle(.secondary)
					}
				}
			}

			if message.id.hasPrefix(ChatSession.summaryPrefix) {
				DisclosureGroup("Earlier conversation, summarized") {
					Text(message.text)
				}
			} else {
				ForEach(message.displayItems) { item in
					switch item {
					case .part(let partItem):
						PartView(part: partItem.part)
					case .activity(let group):
						ActivityGroupRow(group: group)
					}
				}
			}

			if queued {
				HStack(spacing: 8) {
					Label("Queued", systemImage: "clock")
						.font(.caption)
						.foregroundStyle(.secondary)
					Button("Cancel", role: .cancel, action: onCancel)
						.buttonStyle(.borderless)
						.font(.caption)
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
private struct ActivityGroupRow: View {
	let group: ActivityGroup
	@State private var isExpanded = false

	var body: some View {
		DisclosureGroup(isExpanded: $isExpanded) {
			VStack(alignment: .leading, spacing: 6) {
				ForEach(group.items) { item in
					PartView(part: item.part)
				}
			}
			.padding(.top, 4)
		} label: {
			Label(group.title, systemImage: group.hasStreamingReasoning ? "hourglass" : "sparkles")
				.font(.caption.weight(.medium))
				.foregroundStyle(.secondary)
				.accessibilityLabel(group.title)
		}
		.padding(.horizontal, 10)
		.padding(.vertical, 8)
		.background(.quaternary.opacity(0.35), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
		.overlay(
			RoundedRectangle(cornerRadius: 12, style: .continuous)
				.strokeBorder(.separator.opacity(0.3))
		)
	}
}

/// A tool call: its input and output, and Approve / Deny while it waits for the member.
private struct ToolRow: View {
	let tool: UIPart.ToolPart
	@Environment(ChatSession.self) private var session: ChatSession?
	@State private var answered = false
	@State private var expanded = false

	var body: some View {
		VStack(alignment: .leading, spacing: 8) {
			DisclosureGroup(isExpanded: $expanded) {
				VStack(alignment: .leading, spacing: 6) {
					if let input = tool.input { JSONBlock(title: "Input", value: input) }
					if let output = tool.output { JSONBlock(title: "Output", value: output) }
					if let error = tool.errorText {
						Text(error)
							.font(.callout)
							.foregroundStyle(.red)
					}
				}
				.padding(.top, 4)
			} label: {
				HStack(spacing: 8) {
					Label(UIPart.toolTitle(tool.name), systemImage: icon)
						.font(.subheadline.weight(.medium))
						.accessibilityValue(stateText)
					Spacer(minLength: 8)
					StatusBadge(text: stateText, tint: stateTint)
				}
			}

			ForEach(session?.subAgents.runs(forToolCall: tool.toolCallId) ?? []) { run in
				SubAgentRow(run: run)
			}

			if tool.needsApproval {
				Text("\(UIPart.toolTitle(tool.name)) needs your approval to run.")
					.font(.callout)
				HStack {
					Button("Deny", systemImage: "xmark", role: .destructive) { answer(false) }
						.buttonStyle(.bordered)
					Button("Approve", systemImage: "checkmark") { answer(true) }
						.buttonStyle(.borderedProminent)
				}
				.disabled(answered || session?.status != .connected)
			} else if let approved = tool.approved {
				Label(approved ? "Approved" : "Denied", systemImage: approved ? "checkmark.circle" : "xmark.circle")
					.font(.caption)
					.foregroundStyle(approved ? .green : .secondary)
			}
		}
		.padding(10)
		.background(.background.secondary, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
		.overlay(
			RoundedRectangle(cornerRadius: 12, style: .continuous)
				.strokeBorder(.separator.opacity(0.4))
		)
		.onChange(of: tool.toolCallId) { _, _ in
			answered = false
		}
		.onChange(of: tool.needsApproval, initial: true) { before, needsApproval in
			guard needsApproval else { return }
			answered = false
			// Show what is being approved.
			expanded = true
			if !before {
				AccessibilityNotification.Announcement("\(UIPart.toolTitle(tool.name)) needs your approval to run.").post()
			}
		}
	}

	private var icon: String {
		switch tool.state {
		case "approval-requested": "hand.raised"
		case "output-available": "wrench.and.screwdriver"
		case "output-error": "exclamationmark.triangle"
		case "output-denied": "xmark.circle"
		default: "hourglass"
		}
	}

	private var stateText: String {
		switch tool.state {
		case "approval-requested": "Needs approval"
		case "output-available": "Done"
		case "output-error": "Failed"
		case "output-denied": "Denied"
		default: "Running"
		}
	}

	private var stateTint: Color {
		switch tool.state {
		case "approval-requested": .orange
		case "output-available": .green
		case "output-error", "output-denied": .red
		default: .secondary
		}
	}

	private func answer(_ approved: Bool) {
		answered = true
		Task {
			// Offer the buttons again when the answer didn't go out.
			if await session?.answerApproval(tool, approved: approved) != true { answered = false }
		}
	}
}

/// A sub-agent working for a tool call: its status, progress and live text, then its answer or error.
private struct SubAgentRow: View {
	let run: SubAgentRun

	var body: some View {
		VStack(alignment: .leading, spacing: 6) {
			HStack(spacing: 8) {
				Label {
					Text(run.name)
						.font(.subheadline.weight(.medium))
				} icon: {
					if run.status == .running {
						ProgressView().controlSize(.small)
					} else {
						Image(systemName: icon)
					}
				}
				Spacer(minLength: 8)
				StatusBadge(text: statusText, tint: statusTint)
			}
			if run.status == .running {
				if let progress = run.progress {
					if let fraction = progress.fraction {
						ProgressView(progress.text, value: fraction)
					} else {
						Text(progress.text).font(.caption).foregroundStyle(.secondary)
					}
				}
				if !run.text.isEmpty {
					Text(run.text).font(.callout).foregroundStyle(.secondary).lineLimit(4)
				}
			}
			if let error = run.error {
				Text(error).font(.callout).foregroundStyle(.red)
			}
			if run.status == .completed, let summary = run.summary {
				Text(summary).font(.callout).foregroundStyle(.secondary).textSelection(.enabled)
			}
		}
		.padding(8)
		.background(.quaternary.opacity(0.35), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
	}

	private var statusText: String {
		let status = switch run.status {
		case .running: "Working"
		case .completed: "Done"
		case .error: "Failed"
		case .aborted: "Stopped"
		case .interrupted: "Interrupted"
		}
		return run.reason.map { "\(status) (\($0))" } ?? status
	}

	private var statusTint: Color {
		switch run.status {
		case .running: .blue
		case .completed: .green
		case .error, .interrupted: .red
		case .aborted: .orange
		}
	}

	private var icon: String {
		switch run.status {
		case .running: "hourglass"
		case .completed: "checkmark.circle"
		case .error, .interrupted: "exclamationmark.triangle"
		case .aborted: "stop.circle"
		}
	}
}

private struct StatusBadge: View {
	let text: String
	let tint: Color

	var body: some View {
		Text(text)
			.font(.caption2.weight(.medium))
			.foregroundStyle(tint)
			.padding(.horizontal, 7)
			.padding(.vertical, 2)
			.background(tint.opacity(0.14), in: Capsule())
	}
}

private struct PartView: View {
	let part: UIPart

	var body: some View {
		switch part {
		case .text(let text, _):
			MarkdownBlockView(text: text)
		case .reasoning(let text, let streaming):
			DisclosureGroup(streaming ? "Thinking…" : "Reasoning") {
				Text(text)
					.foregroundStyle(.secondary)
					.textSelection(.enabled)
			}
		case .tool(let tool):
			ToolRow(tool: tool)
		case .stepStart:
			EmptyView()
		case .data("agent-progress", let data):
			let progress = AgentProgress(data)
			if let fraction = progress.fraction {
				ProgressView(progress.text, value: fraction)
			} else {
				Label(progress.text, systemImage: "hourglass").foregroundStyle(.secondary)
			}
		case .data(let name, let data):
			Label(data["text"]?.string ?? data["message"]?.string ?? name, systemImage: "info.circle")
				.foregroundStyle(.secondary)
		case .file(let url, let mediaType, let filename):
			if let link = URL(string: url), !url.hasPrefix("data:") {
				Link(filename ?? mediaType, destination: link)
			} else {
				Label(filename ?? mediaType, systemImage: "doc")
			}
		case .source(let url, let title):
			if let url, let link = URL(string: url) {
				Link(title ?? url, destination: link)
			} else {
				Text(title ?? "Source")
			}
		case .unknown(let type, let raw):
			DisclosureGroup("Unsupported content (\(type.isEmpty ? "untyped" : type))") {
				JSONBlock(title: nil, value: raw)
			}
		}
	}
}

private struct JSONBlock: View {
	let title: String?
	let value: JSONValue

	var body: some View {
		VStack(alignment: .leading) {
			if let title {
				Text(title).font(.caption).foregroundStyle(.secondary)
			}
			Text(value.string ?? value.prettyString)
				.font(.caption.monospaced())
				.textSelection(.enabled)
		}
	}
}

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
