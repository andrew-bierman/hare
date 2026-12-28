import HareKit
import SwiftUI

/// The selected org's agents, searchable. Rows push the chat (iPhone) or select it (split view).
struct AgentsList: View {
	/// The split view's selection; nil inside a navigation stack, where rows push instead.
	let selection: Binding<Agent.ID?>?
	@Environment(AppModel.self) private var model
	@State private var query = ""
	@State private var settingsAgent: Agent?
	@State private var showsCreateAgent = false
	@State private var pauseError: String?

	private var canManage: Bool { model.canManageAgents }

	private var shown: [Agent] {
		let query = query.trimmingCharacters(in: .whitespaces)
		guard !query.isEmpty else { return model.agents }
		return model.agents.filter {
			$0.name.localizedStandardContains(query) || ($0.modelId ?? "").localizedStandardContains(query)
		}
	}

	var body: some View {
		list
			.searchable(text: $query, prompt: "Search Agents")
			// A wide detail column keeps the list at a readable measure; compact iPhone is unchanged.
			.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
			.frame(maxWidth: .infinity)
			.navigationTitle("Agents")
			.toolbar {
				if canManage {
					PinnedTrailingToolbarItem {
						Button("New Agent", systemImage: "plus") { showsCreateAgent = true }
					}
				}
			}
			.refreshable { await model.refresh() }
			.overlay {
				if model.agents.isEmpty, model.isLoadingAgents {
					ProgressView("Loading Agents…")
						.padding()
						.frame(maxWidth: .infinity, maxHeight: .infinity)
				} else if model.agents.isEmpty {
					ContentUnavailableView {
						Label("No Agents", systemImage: "person.crop.circle.badge.questionmark")
					} description: {
						Text(
							canManage
								? "Create an agent from a template to start chatting."
								: "An owner or admin of this organization can create one."
						)
					} actions: {
						if canManage {
							Button("Create Agent", systemImage: "plus") { showsCreateAgent = true }
						}
					}
				} else if shown.isEmpty {
					ContentUnavailableView.search(text: query)
				}
			}
			.task(id: model.selectedOrgID) {
				if model.isLoadingAgents { await model.loadAgents() }
			}
			.sheet(item: $settingsAgent) { agent in
				AgentSettingsView(agent: agent, session: nil)
			}
			.sheet(isPresented: $showsCreateAgent) {
				if let orgID = model.selectedOrgID {
					CreateAgentSheet(orgID: orgID)
				}
			}
			.alert(
				"Couldn't Update Agent",
				isPresented: Binding(
					get: { pauseError != nil },
					set: { if !$0 { pauseError = nil } }
				)
			) {
				Button("OK", role: .cancel) {}
			} message: {
				Text(pauseError ?? "")
			}
	}

	@ViewBuilder
	private var list: some View {
		if let selection {
			List(selection: selection) { rows }
		} else {
			List { rows }
		}
	}

	private var rows: some View {
		ForEach(shown) { agent in
			NavigationLink(value: agent.id) {
				AgentRow(agent: agent)
			}
			.agentActions(
				agent,
				settings: $settingsAgent,
				canManage: canManage,
				onTogglePause: { togglePause($0) }
			)
		}
	}

	private func togglePause(_ agent: Agent) {
		guard let orgID = model.selectedOrgID else { return }
		let paused = agent.status != .suspended
		Task {
			do {
				_ = try await model.client.setAgentPaused(
					orgId: orgID, agentId: agent.id, paused: paused)
				await model.loadAgents()
			} catch {
				pauseError = error.localizedDescription
			}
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
						PausedBadge()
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

/// Status badge shown wherever an agent is paused (web terminology: "Paused").
struct PausedBadge: View {
	var body: some View {
		Text("Paused")
			.font(.caption2.weight(.medium))
			.foregroundStyle(.orange)
			.padding(.horizontal, 6)
			.padding(.vertical, 2)
			.background(.orange.opacity(0.15), in: Capsule())
			.accessibilityLabel("Paused")
	}
}

extension View {
	/// Swipe actions and a context menu for an agent row: pause/resume, settings, and copy ID.
	func agentActions(
		_ agent: Agent,
		settings: Binding<Agent?>,
		canManage: Bool = false,
		onTogglePause: @escaping (Agent) -> Void = { _ in }
	) -> some View {
		let paused = agent.status == .suspended
		return self
			.swipeActions(edge: .trailing) {
				Button("Settings", systemImage: "gearshape") { settings.wrappedValue = agent }
					.tint(.gray)
				if canManage {
					Button {
						onTogglePause(agent)
					} label: {
						Label(
							paused ? "Resume agent" : "Pause agent",
							systemImage: paused ? "play.circle" : "pause.circle"
						)
					}
					.tint(paused ? .green : .orange)
				}
			}
			.contextMenu {
				Button("Settings", systemImage: "gearshape") { settings.wrappedValue = agent }
				if canManage {
					Button {
						onTogglePause(agent)
					} label: {
						Label(
							paused ? "Resume agent" : "Pause agent",
							systemImage: paused ? "play.circle" : "pause.circle"
						)
					}
				}
				Button("Copy Agent ID", systemImage: "doc.on.doc") { Pasteboard.copy(agent.id) }
			}
	}
}
