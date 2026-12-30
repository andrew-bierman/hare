import HareKit
import SwiftUI

/// One agent's thread, live and read-only, sized for across the room.
struct TranscriptView: View {
	let agent: Agent
	@Environment(AppModel.self) private var model
	@State private var session: ChatSession?

	var body: some View {
		VStack(spacing: 0) {
			header
			content
		}
		.task(id: agent.id) {
			guard agent.status == .active else { return }
			let session = model.chatSession(for: agent)
			self.session = session
			await session?.run()
		}
	}

	/// Not a navigation title: tvOS lets content scroll beneath one, and truncates a state beside it.
	private var header: some View {
		HStack(spacing: 24) {
			Text(agent.name)
				.font(.title3.weight(.semibold))
				.lineLimit(1)
			Spacer()
			if agent.status == .active {
				RunStateLabel(state: session?.runState ?? .connecting)
					.equatable()
					.font(.headline)
					.fixedSize()
			}
		}
		.frame(maxWidth: 1200)
		.padding(.bottom, 24)
		.accessibilityElement(children: .combine)
		.accessibilityAddTraits(.isHeader)
	}

	@ViewBuilder private var content: some View {
		let entries = TranscriptEntry.entries(for: session?.shown ?? [])
		if let session, !entries.isEmpty {
			TranscriptScroll(agentName: agent.name, session: session, entries: entries)
		} else {
			placeholder
				.frame(maxWidth: .infinity, maxHeight: .infinity)
				// With nothing focused, the remote's Back button can leave the app instead of this screen.
				.focusable()
		}
	}

	@ViewBuilder private var placeholder: some View {
		if agent.status == .suspended {
			ContentUnavailableView(
				"Paused", systemImage: "pause.circle",
				description: Text("\(agent.name) is paused, so its conversation isn't available.")
			)
		} else if case .unreachable(let reason)? = session?.runState {
			ContentUnavailableView {
				Label("Can't Reach Agent", systemImage: "wifi.exclamationmark")
			} description: {
				Text(reason)
			} actions: {
				if let session {
					Button("Try Again", systemImage: "arrow.clockwise") {
						Task { await session.run() }
					}
					.accessibilityHint("Reconnects to \(agent.name)")
				}
			}
		} else if let session, session.hasThread {
			ContentUnavailableView(
				"No Messages Yet", systemImage: "bubble.left.and.bubble.right",
				description: Text("Messages you exchange with \(agent.name) show up here.")
			)
		} else {
			ProgressView("Connecting…")
		}
	}
}

/// The blocks, each focusable: on tvOS a scroll view moves only with focus.
private struct TranscriptScroll: View {
	private enum Target: Hashable {
		case loadEarlier
		case entry(TranscriptEntry.ID)
	}

	private static let end = "transcript-end"

	let agentName: String
	let session: ChatSession
	let entries: [TranscriptEntry]
	@FocusState private var focus: Target?
	/// Whether new blocks scroll into view: until the viewer moves up to read, and again once back at the end.
	@State private var isFollowing = true

	private var newest: Target? { entries.last.map { .entry($0.id) } }

	var body: some View {
		ScrollViewReader { proxy in
			ScrollView {
				LazyVStack(alignment: .leading, spacing: 8) {
					if session.hasThread, session.hasOlder {
						loadEarlier(proxy)
					}
					ForEach(entries) { entry in
						EntryView(entry: entry, agentName: agentName, isFocused: focus == .entry(entry.id))
							.equatable()
							.focusable()
							.focused($focus, equals: .entry(entry.id))
							.id(entry.id)
					}
					footer
				}
				.frame(maxWidth: 1200)
				.frame(maxWidth: .infinity)
				.padding(.vertical, 40)
			}
			.defaultScrollAnchor(.bottom, for: .initialOffset)
			.defaultFocus($focus, newest)
			.onChange(of: focus) { _, focus in
				isFollowing = focus == nil || focus == newest
			}
			// The whole block, not its id: a streaming one grows in place.
			.onChange(of: entries.last) { follow(proxy) }
			.onChange(of: session.runState.detail) { follow(proxy) }
		}
	}

	private func loadEarlier(_ proxy: ScrollViewProxy) -> some View {
		VStack(spacing: 12) {
			// Not disabled while it loads: that would drop its focus. The session ignores a second press.
			Button {
				Task { await loadOlder(proxy) }
			} label: {
				if session.isLoadingOlder {
					HStack(spacing: 16) {
						ProgressView()
						Text("Loading Earlier Messages…")
					}
				} else {
					Text("Load Earlier Messages")
				}
			}
			.focused($focus, equals: .loadEarlier)
			.accessibilityLabel(session.isLoadingOlder ? "Loading Earlier Messages" : "Load Earlier Messages")
			.accessibilityHint("Loads older messages in this conversation")
			if let error = session.historyError {
				Text(error)
					.font(.callout)
					.foregroundStyle(.red)
			}
		}
		.frame(maxWidth: .infinity)
		.padding(.bottom, 24)
	}

	/// What the state in the header has no room for, where the reply would be.
	private var footer: some View {
		VStack(alignment: .leading) {
			if let detail = session.runState.detail {
				Label(detail, systemImage: session.runState.systemImage)
					.font(.callout)
					.foregroundStyle(.secondary)
					.padding(24)
			}
		}
		.frame(maxWidth: .infinity, alignment: .leading)
		.id(Self.end)
	}

	private func follow(_ proxy: ScrollViewProxy) {
		guard isFollowing else { return }
		proxy.scrollTo(Self.end, anchor: .bottom)
		// Focus left on the block that was newest would pull the scroll view back to it.
		if focus != nil { focus = newest }
	}

	/// Keeps the viewer's place: the page loads above the block that was first, so focus moves to that block.
	private func loadOlder(_ proxy: ScrollViewProxy) async {
		let before = entries.map(\.id)
		await session.loadOlder()
		guard session.historyError == nil, focus == .loadEarlier || focus == nil else { return }
		// Not simply the first: paging replaces a compaction's summary with the messages it stood for.
		let now = Set(TranscriptEntry.entries(for: session.shown).map(\.id))
		guard let place = before.first(where: now.contains) else { return }
		proxy.scrollTo(place, anchor: .center)
		// The lazy stack has to lay the block out before it can take focus.
		await Task.yield()
		focus = .entry(place)
	}
}

private struct EntryView: View, Equatable {
	let entry: TranscriptEntry
	let agentName: String
	let isFocused: Bool
	@Environment(\.accessibilityReduceMotion) private var reduceMotion

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.entry == rhs.entry && lhs.agentName == rhs.agentName && lhs.isFocused == rhs.isFocused
	}

	var body: some View {
		VStack(alignment: .leading, spacing: 12) {
			if entry.startsMessage {
				Text(speaker)
					.font(.callout.weight(.semibold))
					.foregroundStyle(entry.role == .assistant ? Color.accentColor : .secondary)
			}
			text
		}
		.padding(24)
		.frame(maxWidth: .infinity, alignment: .leading)
		.background(Color.primary.opacity(isFocused ? 0.12 : 0), in: .rect(cornerRadius: 20))
		.animation(reduceMotion ? nil : .easeOut(duration: 0.15), value: isFocused)
		.accessibilityElement(children: .combine)
	}

	@ViewBuilder private var text: some View {
		switch entry.kind {
		case .text:
			// The headline size: tvOS's `.title3` is so large that one long paragraph overflows the screen.
			Text(AttributedString(inlineMarkdown: entry.text))
				.font(.headline.weight(.regular))
		case .code:
			Text(entry.text)
				.font(.system(.body, design: .monospaced))
		case .activity(let systemImage):
			Label(entry.text, systemImage: systemImage)
				.font(.callout)
				.foregroundStyle(.secondary)
				.lineLimit(4)
		}
	}

	private var speaker: String {
		switch entry.role {
		case .user: "You"
		case .assistant: agentName
		case .system: "System"
		}
	}
}

#Preview {
	let model = AppModel(client: StubHareClient(signedIn: true, thread: StubHareClient.sampleThread))
	return NavigationStack {
		if let agent = model.agents.first { TranscriptView(agent: agent) }
	}
	.environment(model)
	.task { await model.restore() }
}
