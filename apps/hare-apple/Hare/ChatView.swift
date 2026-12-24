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
					ChatThread(session: session, agent: agent, aiConsentAcknowledged: aiConsentAcknowledged)
				}
			} else if noOrganization {
				ContentUnavailableView(
					"No Organization Selected", systemImage: "building.2",
					description: Text("Select an organization to open this agent.")
				)
			} else {
				ProgressView()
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

private struct ChatThread: View {
	@Bindable var session: ChatSession
	let agent: Agent
	let aiConsentAcknowledged: Bool
	@Environment(AppModel.self) private var model
	/// Whether the thread keeps up with the reply: on at the bottom, off once the member scrolls up.
	@State private var following = true
	private var agentName: String { agent.name }

	var body: some View {
		let shown = session.shown
		ScrollViewReader { proxy in
			List {
				if session.hasOlder, !shown.isEmpty {
					Button(session.isLoadingOlder ? "Loading Earlier Messages…" : "Load Earlier Messages") {
						Task { await session.loadOlder() }
					}
					.disabled(session.isLoadingOlder)
					.onAppear { Task { await session.loadOlder() } }
				} else if !shown.isEmpty {
					Text("Start of the conversation")
						.font(.caption)
						.foregroundStyle(.secondary)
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
				if let error = session.errorText {
					Label(error, systemImage: "exclamationmark.triangle")
						.foregroundStyle(.red)
				}
				if let notice = session.notice {
					Label(notice, systemImage: "exclamationmark.circle")
						.foregroundStyle(.secondary)
				}
				if session.canRetry {
					Button("Retry", systemImage: "arrow.clockwise") {
						Task { await session.retry() }
					}
					.disabled(!aiConsentAcknowledged)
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
						.padding()
				} else if shown.isEmpty, !session.isBusy {
					ProgressView("Connecting…")
				}
			}
			.onScrollPhaseChange { _, phase, context in
				switch phase {
				case .tracking, .interacting:
					following = false
				case .idle:
					let geometry = context.geometry
					following = geometry.contentSize.height - geometry.visibleRect.maxY < 80
				default:
					break
				}
			}
			.onChange(of: session.streaming) { _, reply in
				if following, let reply { proxy.scrollTo(reply.id, anchor: .bottom) }
			}
			.onChange(of: shown.last?.id) { previous, id in
				guard let id else { return }
				// The thread just loaded, or the member sent a message.
				if previous == nil || shown.last?.role == .user { following = true }
				if following { proxy.scrollTo(id, anchor: .bottom) }
			}
		}
		.safeAreaInset(edge: .bottom) {
			VStack(spacing: 0) {
				if session.status == .reconnecting {
					Label("Reconnecting… You can keep typing.", systemImage: "wifi.exclamationmark")
						.font(.caption)
						.foregroundStyle(.secondary)
						.padding(.top, 8)
				}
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
				case .connecting: ProgressView()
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

/// Icon-only buttons with a full-size touch target, keeping the title for VoiceOver.
private struct ComposerLabelStyle: LabelStyle {
	func makeBody(configuration: Configuration) -> some View {
		Label(configuration)
			.labelStyle(.iconOnly)
			#if os(iOS)
				.imageScale(.large)
				.frame(minWidth: 44, minHeight: 44)
				.contentShape(.rect)
			#endif
	}
}

private struct Composer: View {
	@Bindable var session: ChatSession
	let aiConsentAcknowledged: Bool

	var body: some View {
		HStack(alignment: .bottom) {
			TextField("Message", text: $session.draft, axis: .vertical)
				.lineLimit(1...8)
				.textFieldStyle(.roundedBorder)
				.onSubmit(send)
			if session.isBusy {
				Button("Stop", systemImage: "stop.circle") {
					Task { await session.stop() }
				}
				.keyboardShortcut(.escape, modifiers: [])
				.disabled(session.status != .connected)
			}
			// Sending while a reply runs queues the message.
			Button("Send", systemImage: "arrow.up.circle.fill", action: send)
				.disabled(
					!aiConsentAcknowledged
						|| session.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
						|| session.status != .connected
				)
		}
		.labelStyle(ComposerLabelStyle())
		.padding()
	}

	private func send() {
		guard aiConsentAcknowledged else { return }
		Task { await session.send() }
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

	var body: some View {
		VStack(alignment: .leading, spacing: 6) {
			HStack {
				Text(message.role == .user ? "You" : "Agent")
					.font(.headline)
				if let time {
					Text(time, format: .dateTime.hour().minute())
						.font(.caption)
						.foregroundStyle(.secondary)
				}
				if streaming { ProgressView().controlSize(.small).accessibilityLabel("Replying") }
			}
			.accessibilityElement(children: .combine)
			.accessibilityAddTraits(.isHeader)
			if message.id.hasPrefix(ChatSession.summaryPrefix) {
				DisclosureGroup("Earlier conversation, summarized") {
					Text(message.text)
				}
			} else {
				ForEach(Array(message.uiParts.enumerated()), id: \.offset) { _, part in
					PartView(part: part)
				}
			}
			if queued {
				HStack {
					Label("Queued", systemImage: "clock")
						.font(.caption)
						.foregroundStyle(.secondary)
					// An explicit style, so a tap elsewhere in the list row doesn't press it.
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
		.contextMenu {
			Button("Copy", systemImage: "doc.on.doc") { Pasteboard.copy(message.text) }
				.disabled(message.text.isEmpty)
			Button {
				report()
			} label: {
				Label(reportTitle, systemImage: reportIcon)
			}
			.disabled(reportState == .reporting || reportState == .reported)
			.accessibilityLabel(reportAccessibilityLabel)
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

/// A tool call: its input and output, and Approve / Deny while it waits for the member.
private struct ToolRow: View {
	let tool: UIPart.ToolPart
	@Environment(ChatSession.self) private var session: ChatSession?
	@State private var answered = false
	@State private var expanded = false

	var body: some View {
		VStack(alignment: .leading) {
			DisclosureGroup(isExpanded: $expanded) {
				if let input = tool.input { JSONBlock(title: "Input", value: input) }
				if let output = tool.output { JSONBlock(title: "Output", value: output) }
				if let error = tool.errorText { Text(error).foregroundStyle(.red) }
			} label: {
				Label(UIPart.toolTitle(tool.name), systemImage: icon)
					.accessibilityValue(stateText)
			}
			ForEach(session?.subAgents.runs(forToolCall: tool.toolCallId) ?? []) { run in
				SubAgentRow(run: run)
			}
			if tool.needsApproval {
				Text("\(UIPart.toolTitle(tool.name)) needs your approval to run.")
					.font(.callout)
				HStack {
					Button("Deny", systemImage: "xmark", role: .destructive) { answer(false) }
						// An explicit style, so a tap elsewhere in the list row doesn't press it.
						.buttonStyle(.bordered)
					Button("Approve", systemImage: "checkmark") { answer(true) }
						.buttonStyle(.borderedProminent)
				}
				.disabled(answered || session?.status != .connected)
			} else if let approved = tool.approved {
				Label(approved ? "Approved" : "Denied", systemImage: approved ? "checkmark.circle" : "xmark.circle")
					.font(.caption)
					.foregroundStyle(.secondary)
			}
		}
		.onChange(of: tool.needsApproval, initial: true) { before, needsApproval in
			guard needsApproval else { return }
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
		VStack(alignment: .leading, spacing: 4) {
			Label {
				Text(run.name)
				Text(statusText)
			} icon: {
				if run.status == .running {
					ProgressView().controlSize(.small)
				} else {
					Image(systemName: icon)
				}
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

	private var icon: String {
		switch run.status {
		case .running: "hourglass"
		case .completed: "checkmark.circle"
		case .error, .interrupted: "exclamationmark.triangle"
		case .aborted: "stop.circle"
		}
	}
}

private struct PartView: View {
	let part: UIPart

	var body: some View {
		switch part {
		case .text(let text, _):
			Text(Self.markdown(text))
				.textSelection(.enabled)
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

	static func markdown(_ text: String) -> AttributedString {
		(try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
			?? AttributedString(text)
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
