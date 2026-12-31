import HareKit
import SwiftUI

/// The selected org's agents. Loading, empty and failed states are rows, so the org picker and Sign Out stay
/// reachable under them.
struct AgentListView: View {
	@Environment(AppModel.self) private var model
	/// The org `model.agents` was last loaded for. Until it matches the selection, the model still holds the
	/// previous org's agents, which can't be opened in the new one.
	@State private var loadedOrgID: Org.ID?
	/// Outlives the alert, so dismissing it doesn't leave the list loading forever.
	@State private var loadFailed = false

	private var agents: [Agent] {
		loadedOrgID == model.selectedOrgID ? model.agents : []
	}

	private var isLoading: Bool {
		// Without an org, a loaded user means the account has none rather than that it is still loading.
		model.selectedOrgID == nil ? model.user == nil : loadedOrgID != model.selectedOrgID
	}

	var body: some View {
		@Bindable var model = model
		List {
			Section {
				if !agents.isEmpty {
					ForEach(agents) { agent in
						NavigationLink(value: agent.id) {
							AgentRow(agent: agent)
								.equatable()
						}
					}
				} else if loadFailed {
					ContentUnavailableView {
						Label("Can't Load Agents", systemImage: "wifi.exclamationmark")
					} actions: {
						Button("Try Again") { Task { await refresh() } }
							.accessibilityHint("Reloads agents for the selected organization")
					}
				} else if isLoading {
					ProgressView("Loading Agents…")
						.frame(maxWidth: .infinity)
				} else {
					ContentUnavailableView(
						"No Agents", systemImage: "person.crop.circle.badge.questionmark",
						description: Text("Agents you create in Hare on iPhone, iPad, or Mac show up here.")
					)
				}
			}
			Section {
				if model.orgs.count > 1 {
					Picker("Organization", selection: $model.selectedOrgID) {
						ForEach(model.orgs) { org in
							Text(org.name).tag(Optional(org.id))
						}
					}
				}
				NavigationLink("AI Data Sharing") {
					List {
						Text(AIDataSharingNotice.disclosure)
						Text(AIDataSharingNotice.providerTerms)
							.foregroundStyle(.secondary)
					}
					.navigationTitle("AI Data Sharing")
				}
				Button("Sign Out", role: .destructive) { Task { await model.signOut() } }
					.accessibilityHint("Signs out of your Hare account on this Watch")
			}
		}
		.navigationTitle("Agents")
		.navigationDestination(for: Agent.ID.self) { id in
			if let agent = model.agents.first(where: { $0.id == id }) {
				AgentView(agent: agent)
					.id(id)
			} else {
				ContentUnavailableView("Agent Not Found", systemImage: "person.crop.circle.badge.questionmark")
			}
		}
		.refreshable { await refresh() }
		.task(id: model.selectedOrgID) {
			guard model.selectedOrgID != nil else { return }
			await load { await model.loadAgents() }
		}
		.onChange(of: model.errorMessage, initial: true) { _, message in
			if message != nil { loadFailed = true }
		}
		.sensoryFeedback(.selection, trigger: model.selectedOrgID) { old, new in
			old != nil && new != nil && old != new
		}
	}

	private func refresh() async {
		await load { await model.refresh() }
	}

	private func load(_ work: () async -> Void) async {
		loadFailed = false
		await work()
		guard !Task.isCancelled else { return }
		if model.errorMessage == nil {
			loadedOrgID = model.selectedOrgID
		} else {
			loadFailed = true
		}
	}
}

private struct AgentRow: View, Equatable {
	let agent: Agent

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.agent == rhs.agent
	}

	private var isActive: Bool { agent.status == .active }

	var body: some View {
		Label {
			VStack(alignment: .leading) {
				Text(agent.name)
				Text(isActive ? "Active" : "Paused")
					.font(.caption)
					.foregroundStyle(isActive ? Color.secondary : .orange)
			}
		} icon: {
			Image(systemName: isActive ? "person.crop.circle" : "pause.circle")
				.foregroundStyle(isActive ? Color.accentColor : .orange)
		}
		.accessibilityElement(children: .combine)
		.accessibilityLabel("\(agent.name), \(isActive ? "Active" : "Paused")")
		.accessibilityHint("Opens conversation with \(agent.name)")
	}
}

#Preview {
	let model = AppModel(client: StubHareClient(signedIn: true))
	return NavigationStack { AgentListView() }
		.environment(model)
		.task { await model.restore() }
}
