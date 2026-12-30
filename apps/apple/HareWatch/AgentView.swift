import HareKit
import SwiftUI

/// What an agent is doing, a quick prompt, and the end of this member's thread with it.
struct AgentView: View {
	let agent: Agent
	@Environment(AppModel.self) private var model
	@State private var session: ChatSession?

	var body: some View {
		Group {
			if agent.status == .suspended {
				// The server refuses a paused agent's thread too, so there is nothing to connect to.
				ContentUnavailableView(
					"Paused", systemImage: "pause.circle",
					description: Text("This agent can't take messages.")
				)
			} else if let session {
				AgentThread(agent: agent, session: session)
			} else {
				ProgressView("Connecting…")
			}
		}
		.navigationTitle(agent.name)
		.task(id: agent.id) {
			guard agent.status == .active else { return }
			// Kept when the view comes back, so a message still being answered stays in the thread.
			if session == nil { session = model.chatSession(for: agent) }
			await session?.run()
		}
	}
}

private struct AgentThread: View {
	let agent: Agent
	let session: ChatSession
	@AppStorage(AIDataSharingConsent.acknowledgedKey) private var consentAcknowledged = false
	@State private var showsConsent = false
	@Environment(\.accessibilityReduceMotion) private var reduceMotion

	/// The newest messages, whole: a reply cut to its last blocks would lose its beginning.
	private static let shownMessages = 4

	var body: some View {
		let state = session.runState
		let entries = TranscriptEntry.entries(for: Array(session.shown.suffix(Self.shownMessages)))
		let newestReply = entries.last { $0.role == .assistant && $0.startsMessage }?.id
		// Nil until the thread loads, so opening an agent stays on its state and only later replies scroll.
		let landedReply: String? = session.hasThread ? (newestReply ?? "") : nil

		ScrollViewReader { proxy in
			List {
				// Above the thread, so asking doesn't mean scrolling past the last reply.
				Section {
					RunStateRow(state: state, notice: session.notice)
						.equatable()
					if consentAcknowledged {
						QuickPrompt(session: session)
					} else {
						// Nothing is sent from this watch before the member agrees.
						Button("Review AI Data Sharing", systemImage: "hand.raised") { showsConsent = true }
							.accessibilityHint("Opens AI data sharing disclosure before sending messages")
					}
				}
				if session.hasThread {
					Section("Latest") {
						if entries.isEmpty {
							Text("No messages yet")
								.foregroundStyle(.secondary)
						}
						ForEach(entries) { entry in
							TranscriptRow(entry: entry, agentName: agent.name)
								.equatable()
						}
					}
				}
			}
			.onChange(of: landedReply) { old, new in
				guard old != nil, let new, !new.isEmpty else { return }
				withAnimation(reduceMotion ? nil : .default) { proxy.scrollTo(new, anchor: .top) }
			}
		}
		.sheet(isPresented: $showsConsent) {
			ConsentSheet { consentAcknowledged = true }
		}
		.sensoryFeedback(trigger: state) { old, new in
			// A run started on another device shows as awaiting its reply, never as working.
			guard old.isWorking || old == .awaitingReply else { return nil }
			switch new {
			case .idle, .needsApproval: return .success
			case .failed: return .error
			case .connecting, .unreachable, .awaitingReply, .working: return nil
			}
		}
	}
}

private struct RunStateRow: View, Equatable {
	let state: AgentRunState
	let notice: String?

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.state == rhs.state && lhs.notice == rhs.notice
	}

	var body: some View {
		VStack(alignment: .leading) {
			RunStateLabel(state: state)
				.equatable()
			if let detail = state.detail {
				Text(detail)
					.font(.footnote)
					.foregroundStyle(.secondary)
			}
			if let notice, notice != state.detail {
				Text(notice)
					.font(.footnote)
					.foregroundStyle(.orange)
			}
		}
		.accessibilityElement(children: .combine)
	}
}

private struct QuickPrompt: View {
	@Bindable var session: ChatSession

	var body: some View {
		TextField("Message", text: $session.draft)
			.submitLabel(.send)
			.onSubmit { Task { await session.send() } }
			// `send` does nothing while disconnected, which would look like a lost message.
			.disabled(session.status != .connected)
			.accessibilityHint(
				session.status == .connected
					? "Type a message and submit to send."
					: "Waiting for connection before sending."
			)
	}
}

private struct ConsentSheet: View {
	let onAgree: () -> Void
	@Environment(\.dismiss) private var dismiss

	var body: some View {
		NavigationStack {
			List {
				Section {
					Text(AIDataSharingConsent.disclosure)
					Text(AIDataSharingConsent.providerTerms)
						.foregroundStyle(.secondary)
				} footer: {
					Text("You can't send messages from this watch until you agree.")
				}
				Section {
					Button("Agree") {
						onAgree()
						dismiss()
					}
					.accessibilityHint("Allows sending messages from this Watch")
					Button("Not Now", role: .cancel) { dismiss() }
						.accessibilityHint("Dismisses without agreeing")
				}
			}
			.navigationTitle("AI Data Sharing")
		}
	}
}

private struct TranscriptRow: View, Equatable {
	let entry: TranscriptEntry
	let agentName: String

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.entry == rhs.entry && lhs.agentName == rhs.agentName
	}

	var body: some View {
		VStack(alignment: .leading) {
			if entry.startsMessage {
				Text(entry.role == .user ? "You" : agentName)
					.font(.caption2)
					.foregroundStyle(.secondary)
			}
			switch entry.kind {
			case .text:
				Text(AttributedString(inlineMarkdown: entry.text))
			case .code:
				Text(entry.text)
					.font(.caption2.monospaced())
			case .activity(let systemImage):
				Label(entry.text, systemImage: systemImage)
					.font(.caption)
					.foregroundStyle(.secondary)
			}
		}
		.accessibilityElement(children: .combine)
	}
}
