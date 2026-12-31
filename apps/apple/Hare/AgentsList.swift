import HareKit
import HareUI
import SwiftUI

/// The selected org's agents, searchable. Rows push the chat (iPhone) or select it (split view).
struct AgentsList: View {
	/// The split view's selection; nil inside a navigation stack, where rows push instead.
	let selection: Binding<Agent.ID?>?
	@Environment(AppModel.self) private var model
	@Environment(\.accessibilityReduceMotion) private var reduceMotion
	enum StatusFilter: String, CaseIterable, Identifiable {
		case all = "All"
		case active = "Active"
		case paused = "Paused"
		var id: String { rawValue }
	}

	@State private var query = ""
	@State private var statusFilter: StatusFilter = .all
	@State private var settingsAgent: Agent?
	@State private var showsCreateAgent = false
	@State private var pauseError: String?
	@State private var pauseFeedbackCount = 0
	@State private var deletingAgent: Agent?
	@State private var deleteError: String?

	private var canManage: Bool { model.canManageAgents }
	private var hasPausedAgents: Bool { model.agents.contains { $0.status == .suspended } }

	private var shown: [Agent] {
		let query = query.trimmingCharacters(in: .whitespaces)
		let effectiveFilter: StatusFilter = hasPausedAgents ? statusFilter : .all
		return model.agents.filter { agent in
			switch effectiveFilter {
			case .all: break
			case .active:
				guard agent.status == .active else { return false }
			case .paused:
				guard agent.status == .suspended else { return false }
			}
			guard !query.isEmpty else { return true }
			return agent.name.localizedStandardContains(query)
				|| (agent.modelId ?? "").localizedStandardContains(query)
		}
	}

	var body: some View {
		list
			.searchable(text: $query, prompt: "Search Agents")
			// A wide detail column keeps the list at a readable measure; compact iPhone is unchanged.
			.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
			.frame(maxWidth: .infinity)
			.navigationTitle("Agents")
			.hareSensoryFeedback(.success, trigger: pauseFeedbackCount)
			.hareSensoryFeedback(.selection, trigger: selection?.wrappedValue)
			.hareSensoryFeedback(.selection, trigger: statusFilter)
			.animation(HareMotion.animation(HareMotion.standard, reduceMotion: reduceMotion), value: shown.count)
			.toolbar {
				if canManage {
					PinnedTrailingToolbarItem {
						Button("New Agent", systemImage: "plus") { showsCreateAgent = true }
							.keyboardShortcut("n")
							.accessibilityLabel("New Agent")
							.accessibilityHint("Create a new agent from a template.")
					}
				}
			}
			.refreshable { await model.refresh() }
			.overlay {
				if model.agents.isEmpty, model.isLoadingAgents {
					List {
						HareSkeletonPlaceholder(isLoading: true) {
							VStack(alignment: .leading, spacing: HareSpacing.sm) {
								HareListRow(title: "Loading assistant", subtitle: "Model and status")
								HareListRow(title: "Loading researcher", subtitle: "Model and status")
								HareListRow(title: "Loading planner", subtitle: "Model and status")
							}
						}
					}
					.accessibilityLabel("Loading agents")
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
					if statusFilter != .all, query.trimmingCharacters(in: .whitespaces).isEmpty {
						ContentUnavailableView {
							Label("No \(statusFilter.rawValue) Agents", systemImage: "line.3.horizontal.decrease.circle")
						} description: {
							Text("Change the status filter to view all agents in this organization.")
						} actions: {
							Button("Clear Filters") { statusFilter = .all }
						}
					} else {
						ContentUnavailableView.search(text: query)
					}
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
			.confirmationDialog(
				"Delete \(deletingAgent?.name ?? "this agent")?",
				isPresented: Binding(
					get: { deletingAgent != nil },
					set: { if !$0 { deletingAgent = nil } }
				),
				titleVisibility: .visible
			) {
				Button("Delete Agent", role: .destructive) {
					if let agent = deletingAgent { deleteAgent(agent) }
				}
				Button("Cancel", role: .cancel) {}
			} message: {
				Text("This removes the agent, its settings, chats, files, schedules, webhooks and workflows. Usage and billing history stay. This cannot be undone.")
			}
			.alert(
				"Couldn't Delete Agent",
				isPresented: Binding(
					get: { deleteError != nil },
					set: { if !$0 { deleteError = nil } }
				)
			) {
				Button("OK", role: .cancel) {}
			} message: {
				Text(deleteError ?? "")
			}
	}

	@ViewBuilder
	private var list: some View {
		if let selection {
			List(selection: selection) {
				statusFilterSection
				rows
			}
		} else {
			List {
				statusFilterSection
				rows
			}
		}
	}

	@ViewBuilder
	private var statusFilterSection: some View {
		if hasPausedAgents {
			Section {
				Picker("Status", selection: $statusFilter) {
					ForEach(StatusFilter.allCases) { filter in
						Text(filter.rawValue).tag(filter)
					}
				}
				.pickerStyle(.segmented)
				.labelsHidden()
			}
		}
	}

	private var rows: some View {
		ForEach(shown) { agent in
			NavigationLink(value: agent.id) {
				AgentRow(agent: agent)
					.equatable()
			}
			.accessibilityLabel(agent.name)
			.accessibilityValue(agent.modelId ?? "No version yet")
			.agentActions(
				agent,
				settings: $settingsAgent,
				canManage: canManage,
				onTogglePause: { togglePause($0) },
				onDelete: { deletingAgent = $0 }
			)
		}
	}

	private func deleteAgent(_ agent: Agent) {
		guard let orgID = model.selectedOrgID else { return }
		Task {
			do {
				_ = try await model.client.deleteAgent(orgId: orgID, agentId: agent.id)
				deletingAgent = nil
				await model.loadAgents()
			} catch {
				deletingAgent = nil
				deleteError = error.localizedDescription
			}
		}
	}

	private func togglePause(_ agent: Agent) {
		guard let orgID = model.selectedOrgID else { return }
		let paused = agent.status != .suspended
		Task {
			do {
				_ = try await model.client.setAgentPaused(
					orgId: orgID, agentId: agent.id, paused: paused)
				pauseFeedbackCount += 1
				await model.loadAgents()
			} catch {
				pauseError = error.localizedDescription
			}
		}
	}
}

struct AgentRow: View, Equatable {
	let agent: Agent
	@ScaledMetric(relativeTo: .title3) private var iconWidth: CGFloat = 24

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.agent == rhs.agent
	}

	var body: some View {
		HStack(spacing: HareSpacing.md) {
			AgentPersonaView(
				agentID: agent.id,
				state: agent.status == .suspended ? .asleep : .idle,
				size: max(28, iconWidth + 4)
			)
			VStack(alignment: .leading, spacing: HareSpacing.xxs) {
				HStack(spacing: HareSpacing.xs) {
					Text(agent.name)
						.font(HareTypography.body.weight(.medium))
					if agent.status == .suspended {
						PausedBadge()
					}
				}
				Text(agent.modelId ?? "No version yet")
					.font(HareTypography.caption)
					.foregroundStyle(HareColors.secondaryLabel)
			}
		}
		.padding(.vertical, HareSpacing.xxs)
		.accessibilityElement(children: .combine)
		.accessibilityHint("Open chat with \(agent.name).")
	}
}

/// Status badge shown wherever an agent is paused (web terminology: "Paused").
struct PausedBadge: View {
	var body: some View {
		HareBadge("Paused", tone: .warning)
			.accessibilityLabel("Paused")
	}
}

extension View {
	/// Swipe actions and a context menu for an agent row: open in new window, pause/resume, settings, and copy ID.
	func agentActions(
		_ agent: Agent,
		settings: Binding<Agent?>,
		canManage: Bool = false,
		onTogglePause: @escaping (Agent) -> Void = { _ in },
		onDelete: @escaping (Agent) -> Void = { _ in }
	) -> some View {
		modifier(
			AgentActionsModifier(
				agent: agent,
				settings: settings,
				canManage: canManage,
				onTogglePause: onTogglePause,
				onDelete: onDelete
			)
		)
	}
}

private struct AgentActionsModifier: ViewModifier {
	let agent: Agent
	@Binding var settings: Agent?
	let canManage: Bool
	let onTogglePause: (Agent) -> Void
	let onDelete: (Agent) -> Void
	@Environment(\.supportsMultipleWindows) private var supportsMultipleWindows
	@Environment(\.openWindow) private var openWindow

	func body(content: Content) -> some View {
		let paused = agent.status == .suspended
		content
			.swipeActions(edge: .trailing) {
				Button("Settings", systemImage: "gearshape") { settings = agent }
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
					.tint(paused ? HareColors.success : HareColors.warning)
				}
			}
			.contextMenu {
				if supportsMultipleWindows {
					Button("Open in New Window", systemImage: "macwindow.badge.plus") {
						openWindow(id: "agent", value: agent.id)
					}
				}
				Button("Settings", systemImage: "gearshape") { settings = agent }
				if canManage {
					Button {
						onTogglePause(agent)
					} label: {
						Label(
							paused ? "Resume agent" : "Pause agent",
							systemImage: paused ? "play.circle" : "pause.circle"
						)
					}
					Button("Delete agent", systemImage: "trash", role: .destructive) {
						onDelete(agent)
					}
				}
				Button("Copy Agent ID", systemImage: "doc.on.doc") { Pasteboard.copy(agent.id) }
			}
	}
}
