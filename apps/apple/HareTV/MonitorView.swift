import HareKit
import SwiftUI

/// Every agent in the selected org as a card with its live run state. A card opens the agent's transcript.
struct MonitorView: View {
	@Environment(AppModel.self) private var model
	@State private var opened: Agent?
	/// The org `model.agents` belongs to. The model keeps the previous org's agents until the next ones load, and
	/// a card for one of those would connect with the wrong org.
	@State private var loadedOrgID: Org.ID?
	@State private var loadFailed = false
	@State private var isRefreshing = false
	@State private var confirmsSignOut = false
	@FocusState private var focusedAgent: Agent.ID?
	#if DEBUG
		@State private var didOpenLaunchAgent = false
	#endif

	private let columns = [GridItem(.adaptive(minimum: 500), spacing: 48)]

	private var isLoaded: Bool {
		model.selectedOrgID != nil && loadedOrgID == model.selectedOrgID
	}

	var body: some View {
		ScrollView {
			VStack(spacing: 48) {
				actions
				content
			}
			.padding(.vertical, 24)
		}
		// A focused card grows past the scroll view's edges.
		.scrollClipDisabled()
		.navigationTitle("Agents")
		.navigationDestination(item: $opened) { agent in
			TranscriptView(agent: agent)
		}
		.task(id: model.selectedOrgID) { await load() }
		.onChange(of: model.errorMessage, initial: true) { _, message in
			if message != nil { loadFailed = true }
		}
	}

	/// In the scroll content rather than a bar, where the remote reaches it by moving up from the cards.
	private var actions: some View {
		HStack(spacing: 24) {
			if model.orgs.count > 1 {
				@Bindable var model = model
				Picker("Organization", systemImage: "building.2", selection: $model.selectedOrgID) {
					ForEach(model.orgs) { org in
						Text(org.name).tag(Optional(org.id))
					}
				}
				.pickerStyle(.menu)
			}
			Spacer()
			Button("Refresh", systemImage: "arrow.clockwise") { Task { await refresh() } }
				.disabled(isRefreshing)
				.accessibilityHint("Reloads agents for the selected organization")
			Button("Sign Out", systemImage: "rectangle.portrait.and.arrow.right") { confirmsSignOut = true }
				.accessibilityHint("Signs out of your Hare account on this TV")
				.confirmationDialog("Sign out of Hare on this TV?", isPresented: $confirmsSignOut, titleVisibility: .visible) {
					Button("Sign Out", role: .destructive) { Task { await model.signOut() } }
					Button("Cancel", role: .cancel) {}
				}
		}
		.frame(maxWidth: .infinity)
		.focusSection()
	}

	@ViewBuilder private var content: some View {
		if isLoaded, !model.agents.isEmpty {
			LazyVGrid(columns: columns, spacing: 48) {
				ForEach(model.agents) { agent in
					AgentCard(agent: agent) { opened = agent }
						.equatable()
						.focused($focusedAgent, equals: agent.id)
				}
			}
			.focusSection()
		} else {
			Group {
				if isLoaded {
					ContentUnavailableView(
						"No Agents", systemImage: "person.crop.circle.badge.questionmark",
						description: Text("Agents you create in Hare on iPhone, iPad, or Mac show up here.")
					)
				} else if loadFailed {
					ContentUnavailableView {
						Label("Can't Load Agents", systemImage: "exclamationmark.triangle")
					} description: {
						Text("Unable to load agents for this organization.")
					} actions: {
						Button("Try Again", systemImage: "arrow.clockwise") { Task { await refresh() } }
							.disabled(isRefreshing)
					}
				} else if model.user != nil, model.orgs.isEmpty {
					// The user loads after the orgs, so there really are none.
					ContentUnavailableView(
						"No Organizations", systemImage: "building.2",
						description: Text("Create an organization in Hare on iPhone, iPad, or Mac, or accept an invite.")
					)
				} else {
					ProgressView("Loading Agents…")
				}
			}
			.frame(maxWidth: .infinity, minHeight: 600)
		}
	}

	private func load() async {
		guard let orgID = model.selectedOrgID else { return }
		loadFailed = false
		let isFirstLoad = loadedOrgID == nil
		await model.loadAgents()
		finishLoading(orgID)
		// Until the cards exist, focus can only start on the controls above them.
		if isFirstLoad, isLoaded, opened == nil {
			await Task.yield()
			focusedAgent = model.agents.first?.id
		}
	}

	private func refresh() async {
		guard !isRefreshing else { return }
		isRefreshing = true
		defer { isRefreshing = false }
		loadFailed = false
		model.errorMessage = nil
		await model.refresh()
		if let orgID = model.selectedOrgID { finishLoading(orgID) }
	}

	private func finishLoading(_ orgID: Org.ID) {
		guard !Task.isCancelled, model.selectedOrgID == orgID else { return }
		guard model.errorMessage == nil else {
			loadFailed = true
			return
		}
		loadedOrgID = orgID
		#if DEBUG
			// Screenshots: `-HareSelectAgent <id>` opens that agent's transcript, once.
			if !didOpenLaunchAgent, let id = UserDefaults.standard.string(forKey: "HareSelectAgent") {
				didOpenLaunchAgent = true
				opened = model.agents.first { $0.id == id }
			}
		#endif
	}
}

/// One agent. The card owns its chat session, so only cards on screen hold a socket.
private struct AgentCard: View, Equatable {
	let agent: Agent
	let open: () -> Void
	@Environment(AppModel.self) private var model
	@State private var session: ChatSession?

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.agent == rhs.agent
	}

	private var isActive: Bool { agent.status == .active }

	private var state: AgentRunState { session?.runState ?? .connecting }

	var body: some View {
		Button(action: open) {
			VStack(alignment: .leading, spacing: 12) {
				Text(agent.name)
					.font(.headline)
					.lineLimit(1)
				Text(agent.modelId ?? "No version yet")
					.font(.caption)
					.foregroundStyle(.secondary)
					.lineLimit(1)
				Group {
					if isActive {
						RunStateLabel(state: state)
							.equatable()
					} else {
						Label("Paused", systemImage: "pause.circle")
							.foregroundStyle(.secondary)
					}
				}
				.font(.callout)
				.lineLimit(1)
				Text(preview)
					.font(.body)
					.foregroundStyle(.secondary)
					.multilineTextAlignment(.leading)
					.lineLimit(3, reservesSpace: true)
			}
			.padding(32)
			.frame(maxWidth: .infinity, alignment: .leading)
		}
		.buttonStyle(.card)
		.accessibilityHint("Opens agent transcript")
		.task(id: isActive) {
			guard isActive else {
				self.session = nil
				return
			}
			// Kept across a visit to the transcript, so the card comes back with its text.
			let session = self.session ?? model.chatSession(for: agent)
			self.session = session
			await session?.run()
		}
	}

	/// The newest text in the thread, or why there is none.
	private var preview: AttributedString {
		guard isActive, let session else { return AttributedString() }
		// Newest message first: only the last one or two are split into blocks on each streamed chunk.
		for message in session.shown.reversed() {
			if let entry = TranscriptEntry.entries(for: [message]).last(where: { $0.kind == .text }) {
				return AttributedString(inlineMarkdown: entry.text)
			}
		}
		return AttributedString(state.detail ?? (session.hasThread ? "No messages yet" : ""))
	}
}

#Preview {
	let model = AppModel(client: StubHareClient(signedIn: true))
	return NavigationStack { MonitorView() }
		.environment(model)
		.task { await model.restore() }
}
