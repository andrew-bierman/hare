import HareKit
import SwiftUI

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

	var body: some View {
		#if os(iOS)
			if sizeClass == .compact {
				// A sheet, not an inspector: on iOS a compact inspector is always
				// installed and can hang the navigation transition.
				chatContent
					.sheet(isPresented: $showsSettings) {
						AgentSettingsView(agent: agent, session: session) { showsSettings = false }
					}
			} else {
				chatContent
					.inspector(isPresented: $showsSettings) {
						AgentSettingsView(agent: agent, session: session) { showsSettings = false }
							.inspectorColumnWidth(min: 320, ideal: 380, max: 520)
					}
			}
		#else
			chatContent
				.inspector(isPresented: $showsSettings) {
					AgentSettingsView(agent: agent, session: session) { showsSettings = false }
						.inspectorColumnWidth(min: 320, ideal: 380, max: 520)
				}
		#endif
	}

	private var chatContent: some View {
		Group {
			if let session {
				ChatThread(session: session, agent: agent)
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
					.accessibilityIdentifier("agent-settings-button")
					.keyboardShortcut("i", modifiers: [.command, .option])
					.help("Agent Settings")
			}
		}
		.task(id: agent.id) {
			let session = model.chatSession(for: agent)
			if let session {
				noOrganization = false
				self.session = session
				await session.run()
			} else {
				noOrganization = true
			}
		}
	}
}

private struct ChatThread: View {
	@Bindable var session: ChatSession
	let agent: Agent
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
						onCancel: { Task { try? await session.cancelQueued(message.id) } }
					)
					.id(message.id)
				}
				if let error = session.errorText {
					Label(error, systemImage: "exclamationmark.triangle")
						.foregroundStyle(.red)
				}
				if session.canRetry {
					Button("Retry", systemImage: "arrow.clockwise") {
						Task { await session.retry() }
					}
				}
			}
			.overlay {
				if shown.isEmpty, session.status == .connected, !session.isBusy {
					ContentUnavailableView(
						"Start Talking to \(agentName)", systemImage: "bubble.left.and.text.bubble.right",
						description: Text("Type a message below.")
					)
				} else if shown.isEmpty, session.status != .connected, let error = session.connectionError {
					Label("Can't reach the agent yet: \(error). Retrying…", systemImage: "wifi.exclamationmark")
						.font(.callout)
						.foregroundStyle(.secondary)
						.padding()
				}
			}
			.onChange(of: shown.last?.parts.count) {
				if let last = shown.last { proxy.scrollTo(last.id, anchor: .bottom) }
			}
		}
		.safeAreaInset(edge: .bottom) {
			Composer(session: session)
		}
		.environment(session)
		.toolbar {
			ToolbarItem {
				switch session.status {
				case .connected: EmptyView()
				case .connecting: ProgressView()
				case .reconnecting: Label("Reconnecting", systemImage: "wifi.exclamationmark")
				}
			}
			// Only agents with voice on (definition and org) take calls.
			if session.voiceEnabled {
				ToolbarItem {
					CallButton(agent: agent)
				}
			}
		}
	}
}

private struct Composer: View {
	@Bindable var session: ChatSession

	var body: some View {
		HStack(alignment: .bottom) {
			TextField("Message", text: $session.draft, axis: .vertical)
				.accessibilityIdentifier("chat-composer")
				.lineLimit(1...8)
				.textFieldStyle(.roundedBorder)
				.onSubmit(send)
			if session.isBusy {
				Button("Stop", systemImage: "stop.circle") {
					Task { await session.stop() }
				}
				.keyboardShortcut(.escape, modifiers: [])
			}
			// Sending while a reply runs queues the message.
			Button("Send", systemImage: "arrow.up.circle.fill", action: send)
				.accessibilityIdentifier("chat-send")
				.disabled(session.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || session.status != .connected)
		}
		.labelStyle(.iconOnly)
		.padding()
		.background(.bar)
	}

	private func send() {
		Task { await session.send() }
	}
}

private struct MessageRow: View {
	let message: UIMessage
	let time: Date?
	let queued: Bool
	let streaming: Bool
	let onCancel: () -> Void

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
				if streaming { ProgressView().controlSize(.small) }
			}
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
					Button("Cancel", role: .cancel, action: onCancel)
						.font(.caption)
				}
			}
		}
		.contextMenu {
			Button("Copy", systemImage: "doc.on.doc") { Pasteboard.copy(message.text) }
				.disabled(message.text.isEmpty)
		}
	}
}

/// A tool call: its input and output, and Approve / Deny while it waits for the member.
private struct ToolRow: View {
	let tool: UIPart.ToolPart
	@Environment(ChatSession.self) private var session: ChatSession?
	@State private var answered = false

	var body: some View {
		VStack(alignment: .leading) {
			DisclosureGroup {
				if let input = tool.input { JSONBlock(title: "Input", value: input) }
				if let output = tool.output { JSONBlock(title: "Output", value: output) }
				if let error = tool.errorText { Text(error).foregroundStyle(.red) }
			} label: {
				Label(UIPart.toolTitle(tool.name), systemImage: icon)
			}
			ForEach(session?.subAgents.runs(forToolCall: tool.toolCallId) ?? []) { run in
				SubAgentRow(run: run)
			}
			if tool.needsApproval {
				Text("\(UIPart.toolTitle(tool.name)) needs your approval to run.")
					.font(.callout)
				HStack {
					Button("Deny", systemImage: "xmark", role: .destructive) { answer(false) }
					Button("Approve", systemImage: "checkmark") { answer(true) }
						.buttonStyle(.borderedProminent)
				}
				.disabled(answered || session == nil)
			} else if let approved = tool.approved {
				Label(approved ? "Approved" : "Denied", systemImage: approved ? "checkmark.circle" : "xmark.circle")
					.font(.caption)
					.foregroundStyle(.secondary)
			}
		}
	}

	private var icon: String {
		if tool.needsApproval { return "hand.raised" }
		return tool.isFinished ? "wrench.and.screwdriver" : "hourglass"
	}

	private func answer(_ approved: Bool) {
		answered = true
		Task { await session?.answerApproval(tool, approved: approved) }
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
