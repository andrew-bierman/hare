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
	@State private var showsArchived = false
	@State private var action: AgentAction?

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
						if !model.archivedAgents.isEmpty {
							Button("View Archived", systemImage: "archivebox") { showsArchived = true }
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
			.sheet(isPresented: $showsArchived) { ArchivedAgentsView() }
			.agentLifecycle($action)
	}

	@ViewBuilder
	private var list: some View {
		if let selection {
			List(selection: selection) {
				statusFilterSection
				rows
				archivedSection
			}
		} else {
			List {
				statusFilterSection
				rows
				archivedSection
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
			AgentListItemRow(agent: agent, settings: $settingsAgent, action: $action)
		}
	}

	@ViewBuilder
	private var archivedSection: some View {
		if !model.archivedAgents.isEmpty {
			Section {
				Button {
					showsArchived = true
				} label: {
					LabeledContent {
						Text(model.archivedAgents.count, format: .number)
					} label: {
						Label("Archived", systemImage: "archivebox")
					}
				}
				.accessibilityIdentifier("archivedAgents")
				.selectionDisabled()
			}
		}
	}
}

struct AgentRow: View, Equatable {
	let agent: Agent
	var isArchived = false
	@ScaledMetric(relativeTo: .title3) private var iconWidth: CGFloat = 24

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.agent == rhs.agent && lhs.isArchived == rhs.isArchived
	}

	var body: some View {
		HStack(spacing: HareSpacing.md) {
			AgentPersonaView(
				agentID: agent.id,
				state: isArchived || agent.status == .suspended ? .asleep : .idle,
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
		.accessibilityHint(isArchived ? "Archived." : "Open chat with \(agent.name).")
	}
}

/// Status badge shown wherever an agent is paused (web terminology: "Paused").
struct PausedBadge: View {
	var body: some View {
		HareBadge("Paused", tone: .warning)
			.accessibilityLabel("Paused")
	}
}
