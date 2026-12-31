import HareKit
import HareUI
import SwiftUI

/// The org at a glance: what its agents are doing, how the last week went, then its agents and spend.
struct HomeView: View {
	/// The split view's selection; nil inside a navigation stack, where rows push instead.
	let selection: Binding<Agent.ID?>?
	@Environment(AppModel.self) private var model
	@Environment(\.scenePhase) private var scenePhase
	@Environment(\.accessibilityReduceMotion) private var reduceMotion
	@State private var settingsAgent: Agent?
	@State private var showsCreateAgent = false
	@State private var showsUsage = false
	@State private var pauseError: String?
	@State private var pauseFeedbackCount = 0
	@State private var refreshFeedbackCount = 0

	private var canManage: Bool { model.canManageAgents }
	private var knownAgentIDs: Set<Agent.ID> { Set(model.agents.map(\.id)) }

	/// Whether to read activity at all: the first load, each org switch, and each return to the app.
	private struct LoadKey: Hashable {
		let orgID: Org.ID?
		let isOnScreen: Bool
	}

	/// Whether to keep reading it: only while a run is live.
	private struct PollKey: Hashable {
		let load: LoadKey
		let hasLiveRuns: Bool
	}

	private var loadKey: LoadKey {
		LoadKey(orgID: model.selectedOrgID, isOnScreen: scenePhase != .background)
	}

	private var pollKey: PollKey {
		PollKey(load: loadKey, hasLiveRuns: model.activity?.live.isEmpty == false)
	}

	var body: some View {
		list
		// Keep the feed at a readable measure on wide or unfolded displays; compact iPhone is unchanged.
		.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
		.frame(maxWidth: .infinity)
		.navigationTitle("Home")
		.refreshable {
			await model.refresh()
			refreshFeedbackCount += 1
		}
		.hareSensoryFeedback(.selection, trigger: model.selectedOrgID)
		.hareSensoryFeedback(.success, trigger: pauseFeedbackCount)
		.hareSensoryFeedback(.impact, trigger: refreshFeedbackCount)
		.animation(HareMotion.animation(HareMotion.standard, reduceMotion: reduceMotion), value: model.agents.count)
		.toolbar {
			if model.orgs.count > 1 {
				PinnedTrailingToolbarItem {
					organizationMenu
				}
			} else {
				ToolbarItem(placement: .primaryAction) {
					organizationMenu
						.disabled(true)
				}
				.duoVisibilityPriority(.low)
			}
			if canManage {
				PinnedTrailingToolbarItem {
					Button("New Agent", systemImage: "plus") { showsCreateAgent = true }
						.keyboardShortcut("n")
						.accessibilityLabel("New Agent")
						.accessibilityHint("Create a new agent from a template.")
				}
			}
		}
		.task(id: model.selectedOrgID) {
			if model.isLoadingAgents { await model.loadAgents() }
		}
		// Both tasks end when Home goes off screen: another tab, a pushed chat, or the background.
		.task(id: loadKey) {
			if loadKey.isOnScreen {
				async let activity: Void = model.loadActivity()
				async let usage: Void = model.loadUsage()
				_ = await (activity, usage)
			}
		}
		.task(id: pollKey) {
			guard pollKey.load.isOnScreen, pollKey.hasLiveRuns else { return }
			await model.pollLiveActivity()
		}
		.sheet(item: $settingsAgent) { agent in
			AgentSettingsView(agent: agent, session: nil)
		}
		.sheet(isPresented: $showsCreateAgent) {
			if let orgID = model.selectedOrgID {
				CreateAgentSheet(orgID: orgID)
			}
		}
		.sheet(isPresented: $showsUsage) {
			NavigationStack {
				UsageView()
					.toolbar {
						ToolbarItem(placement: .cancellationAction) {
							HareDismissButton { showsUsage = false }
						}
					}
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

	private var organizationMenu: some View {
		Menu("Organization", systemImage: "building.2") { OrgPicker() }
			.accessibilityLabel("Organization")
			.accessibilityHint("Switch active organization.")
	}

	@ViewBuilder
	private var list: some View {
		if let selection {
			List(selection: selection) {
				activity
				agents
				spend
			}
		} else {
			List {
				activity
				agents
				spend
			}
		}
	}

	@ViewBuilder
	private var activity: some View {
		if let failure = model.activityFailure {
			Section {
				HareInlineErrorView(
					failure.message,
					retryTitle: "Try Again",
					retryAccessibilityIdentifier: "activityRetry"
				) {
					Task { await model.loadActivity() }
				}
				.accessibilityIdentifier("activityUnavailable")
			}
		}
		if let activity = model.activity {
			let agentIDs = knownAgentIDs
			if activity.hasRuns {
				ActivitySections(activity: activity, knownAgentIDs: agentIDs, selection: selection)
			} else {
				Section {
					ContentUnavailableView(
						"No Runs Yet", systemImage: "hare",
						description: Text("Chat with an agent, or give it a schedule or webhook, and its runs show up here.")
					)
				}
				TriggersSection(triggers: activity.triggers, knownAgentIDs: agentIDs, selection: selection)
			}
		} else if model.activityFailure == nil, model.selectedOrgID != nil {
			Section {
				ActivitySkeletonRows()
			}
		}
	}

	private var agents: some View {
		Section("Agents") {
			ForEach(model.agents) { agent in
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
					onTogglePause: { togglePause($0) }
				)
			}
			if model.agents.isEmpty {
				if model.isLoadingAgents {
					AgentsSkeletonRows()
				} else {
					ContentUnavailableView {
						Label("No Agents Yet", systemImage: "person.crop.circle.badge.questionmark")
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
				}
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

	private var spend: some View {
		Section {
			if let summary = model.usageSummary {
				LabeledContent(
					"Balance",
					value: summary.mode == .selfHosted ? "Self-hosted" : Price.usd(summary.balanceMicroUsd)
				)
				.accessibilityIdentifier("homeBalance")
				LabeledContent("Today's Spend", value: Price.usd(summary.todayOrgSpendMicroUsd))
					.accessibilityIdentifier("homeTodaySpend")
			}
			if selection == nil {
				NavigationLink {
					UsageView()
				} label: {
					Label("Balance and Today's Spend", systemImage: "creditcard")
				}
				.accessibilityHint("View organization balance, daily spend, and provider keys.")
			} else {
				Button {
					showsUsage = true
				} label: {
					Label("Balance and Today's Spend", systemImage: "creditcard")
				}
				.accessibilityHint("View organization balance, daily spend, and provider keys.")
			}
		} header: {
			Text("Spend")
		} footer: {
			if let org = model.selectedOrg {
				Text("Your role in \(org.name) is \(org.role.memberLabel.lowercased()).")
					.font(HareTypography.footnote)
					.foregroundStyle(HareColors.secondaryLabel)
					.accessibilityIdentifier("homeOrgRole")
			}
		}
	}
}

private struct ActivitySkeletonRows: View {
	var body: some View {
		HareSkeletonPlaceholder(isLoading: true) {
			VStack(alignment: .leading, spacing: HareSpacing.sm) {
				HareListRow(title: "Loading recent activity", subtitle: "Runs and token totals")
				HareListRow(title: "Loading agent summary", subtitle: "Last 7 days")
			}
		}
		.accessibilityLabel("Loading activity")
	}
}

private struct AgentsSkeletonRows: View {
	var body: some View {
		HareSkeletonPlaceholder(isLoading: true) {
			VStack(alignment: .leading, spacing: HareSpacing.sm) {
				HareListRow(title: "Loading assistant", subtitle: "Model and timezone")
				HareListRow(title: "Loading researcher", subtitle: "Model and timezone")
			}
		}
		.accessibilityLabel("Loading agents")
	}
}
