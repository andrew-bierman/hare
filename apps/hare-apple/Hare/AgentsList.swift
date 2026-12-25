import HareKit
import SwiftUI

/// The selected org's agents, searchable. Rows push the chat (iPhone) or select it (split view).
struct AgentsList: View {
	/// The split view's selection; nil inside a navigation stack, where rows push instead.
	let selection: Binding<Agent.ID?>?
	@Environment(AppModel.self) private var model
	@State private var query = ""
	@State private var settingsAgent: Agent?
	@State private var isInitialLoad = true

	private var shown: [Agent] {
		let query = query.trimmingCharacters(in: .whitespaces)
		guard !query.isEmpty else { return model.agents }
		return model.agents.filter {
			$0.name.localizedStandardContains(query) || ($0.modelId ?? "").localizedStandardContains(query)
		}
	}

	private var isLoadingInitialAgents: Bool {
		isInitialLoad && model.agents.isEmpty && model.errorMessage == nil
	}

	var body: some View {
		List(selection: selection) {
			ForEach(shown) { agent in
				NavigationLink(value: agent.id) {
					AgentRow(agent: agent)
				}
				.agentActions(agent, settings: $settingsAgent)
			}
		}
		.navigationTitle("Agents")
		.searchable(text: $query, prompt: "Search Agents")
		.refreshable { await model.refresh() }
		.overlay {
			if isLoadingInitialAgents {
				ProgressView("Loading Agents…")
					.padding()
					.frame(maxWidth: .infinity, maxHeight: .infinity)
			} else if model.agents.isEmpty {
				ContentUnavailableView(
					"No Agents", systemImage: "person.crop.circle.badge.questionmark",
					description: Text("Agents you create on the web show up here.")
				)
			} else if shown.isEmpty {
				ContentUnavailableView.search(text: query)
			}
		}
		.task(id: model.selectedOrgID) {
			guard model.agents.isEmpty else {
				isInitialLoad = false
				return
			}
			guard model.selectedOrgID != nil else { return }
			await model.loadAgents()
			isInitialLoad = false
		}
		.onChange(of: model.agents.isEmpty) { _, isEmpty in
			if !isEmpty { isInitialLoad = false }
		}
		.sheet(item: $settingsAgent) { agent in
			AgentSettingsView(agent: agent, session: nil)
		}
	}
}

struct AgentRow: View {
	let agent: Agent

	var body: some View {
		HStack(spacing: 12) {
			Image(systemName: agent.status == .active ? "person.crop.circle" : "pause.circle")
				.font(.title3)
				.foregroundStyle(agent.status == .active ? Color.accentColor : .secondary)
				.frame(width: 24)
			VStack(alignment: .leading, spacing: 2) {
				HStack(spacing: 6) {
					Text(agent.name)
						.font(.body.weight(.medium))
					if agent.status == .suspended {
						Text("Suspended")
							.font(.caption2.weight(.medium))
							.foregroundStyle(.orange)
							.padding(.horizontal, 6)
							.padding(.vertical, 2)
							.background(.orange.opacity(0.15), in: Capsule())
					}
				}
				Text(agent.modelId ?? "No version yet")
					.font(.caption)
					.foregroundStyle(.secondary)
			}
		}
		.padding(.vertical, 2)
	}
}

extension View {
	/// Swipe actions and a context menu for an agent row: settings and copy ID.
	func agentActions(_ agent: Agent, settings: Binding<Agent?>) -> some View {
		self
			.swipeActions(edge: .trailing) {
				Button("Settings", systemImage: "gearshape") { settings.wrappedValue = agent }
					.tint(.gray)
			}
			.contextMenu {
				Button("Settings", systemImage: "gearshape") { settings.wrappedValue = agent }
				Button("Copy Agent ID", systemImage: "doc.on.doc") { Pasteboard.copy(agent.id) }
			}
	}
}
