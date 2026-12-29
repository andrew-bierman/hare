import HareKit
import SwiftUI

/// The org at a glance: what its agents are doing, how the last week went, then its agents and spend.
struct HomeView: View {
	/// The split view's selection; nil inside a navigation stack, where rows push instead.
	let selection: Binding<Agent.ID?>?
	@Environment(AppModel.self) private var model
	@Environment(\.scenePhase) private var scenePhase
	@State private var settingsAgent: Agent?
	@State private var showsCreateAgent = false
	@State private var showsUsage = false
	@State private var pauseError: String?

	private var canManage: Bool { model.canManageAgents }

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
		.refreshable { await model.refresh() }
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
			while (try? await Task.sleep(for: AppModel.activityPollInterval)) != nil {
				await model.loadActivity()
			}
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
							Button("Done") { showsUsage = false }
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
				LabeledContent {
					Button("Try Again") { Task { await model.loadActivity() } }
						.buttonStyle(.borderless)
						.accessibilityIdentifier("activityRetry")
				} label: {
					Label(failure.message, systemImage: "chart.bar.xaxis")
						.foregroundStyle(.secondary)
						.accessibilityIdentifier("activityUnavailable")
				}
			}
		}
		if let activity = model.activity {
			if activity.hasRuns {
				ActivitySections(activity: activity, selection: selection)
			} else {
				Section {
					ContentUnavailableView(
						"No Runs Yet", systemImage: "hare",
						description: Text("Chat with an agent, or give it a schedule or webhook, and its runs show up here.")
					)
				}
				TriggersSection(triggers: activity.triggers, selection: selection)
			}
		} else if model.activityFailure == nil, model.selectedOrgID != nil {
			Section { LoadingRow(title: "Loading activity…") }
		}
	}

	private var agents: some View {
		Section("Agents") {
			ForEach(model.agents) { agent in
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
			if model.agents.isEmpty {
				if model.isLoadingAgents {
					LoadingRow(title: "Loading agents…")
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
			} else {
				Button {
					showsUsage = true
				} label: {
					Label("Balance and Today's Spend", systemImage: "creditcard")
				}
			}
		} header: {
			Text("Spend")
		} footer: {
			if let org = model.selectedOrg {
				Text("Your role in \(org.name) is \(org.role.memberLabel.lowercased()).")
					.accessibilityIdentifier("homeOrgRole")
			}
		}
	}
}

private struct LoadingRow: View {
	let title: LocalizedStringKey

	var body: some View {
		HStack(spacing: 8) {
			ProgressView().controlSize(.small)
			Text(title).foregroundStyle(.secondary)
		}
		.frame(maxWidth: .infinity, alignment: .center)
		.padding(.vertical, 4)
	}
}
