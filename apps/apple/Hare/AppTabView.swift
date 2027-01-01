import HareKit
import HareUI
import SwiftUI

/// iOS shell: Home, Agents and Account tabs (Members and Usage join in the regular-width sidebar),
/// each owning its `NavigationStack`. `.sidebarAdaptable` keeps one container across the compact tab
/// bar and the regular-width sidebar on iPad and iPhone Duo's inner display, so a fold or resize preserves
/// selection and navigation state without nesting a second split-view sidebar inside a tab.
///
/// Safe areas, the Duo fold and its camera regions are left to the system containers; no
/// `GeometryProxy.safeAreaInsets` math is applied.
struct AppTabView: View {
	#if os(iOS)
		@Environment(\.horizontalSizeClass) private var sizeClass
	#endif
	/// Compact and regular width keep the keys they had before the shells merged, so a restored
	/// selection survives the upgrade and each layout keeps its old default (Home vs. Agents).
	@SceneStorage("tab") private var compactTab: AppSection = .home
	@SceneStorage("section") private var regularSection: AppSection = .home
	@State private var agentsPath = NavigationPath()
	#if DEBUG && os(iOS)
		@State private var didOpenLaunchAgent = false
	#endif

	private var tabSelection: Binding<AppSection> {
		#if os(iOS)
			if sizeClass == .compact { return $compactTab }
		#endif
		return $regularSection
	}

	private var currentTab: AppSection {
		tabSelection.wrappedValue
	}

	private func select(_ section: AppSection) {
		#if os(iOS)
			if sizeClass == .compact {
				compactTab = section
			} else {
				regularSection = section
			}
		#else
			regularSection = section
		#endif
	}

	var body: some View {
		TabView(selection: tabSelection) {
			Tab(AppSection.home.title, systemImage: AppSection.home.systemImage, value: .home) {
				NavigationStack {
					HomeView(selection: nil)
						.agentDestination()
				}
			}
			Tab(AppSection.agents.title, systemImage: AppSection.agents.systemImage, value: .agents) {
				NavigationStack(path: $agentsPath) {
					AgentsList(selection: nil)
						.agentDestination()
				}
			}
			#if os(iOS)
				// Compact iPhone keeps its three tabs; Members and Usage stay in the regular-width
				// sidebar and remain reachable from Account whenever compact width hides them.
				if sizeClass != .compact {
					Tab(AppSection.members.title, systemImage: AppSection.members.systemImage, value: AppSection.members) {
						NavigationStack { MembersView() }
					}
					Tab(AppSection.usage.title, systemImage: AppSection.usage.systemImage, value: AppSection.usage) {
						NavigationStack { UsageView() }
					}
				}
			#endif
			Tab(AppSection.account.title, systemImage: AppSection.account.systemImage, value: .account) {
				AccountTab()
			}
		}
		.hareSensoryFeedback(.selection, trigger: currentTab)
		#if os(iOS)
			.tabViewStyle(.sidebarAdaptable)
			.sidebarFirstTabBarPlacement()
			// System tab-sidebar header; the compact tab bar ignores it.
			.tabViewSidebarHeader {
				Text("Hare").font(.headline)
			}
			#if DEBUG
				// Screenshots: `-HareSelectAgent <id>` pushes that agent's chat on the Agents tab, once.
				.onAppear {
					guard !didOpenLaunchAgent, agentsPath.isEmpty,
						let agentID = UserDefaults.standard.string(forKey: "HareSelectAgent")
					else { return }
					didOpenLaunchAgent = true
					select(.agents)
					agentsPath.append(agentID)
				}
			#endif
			.onChange(of: sizeClass) { _, newValue in
				// Carry the selection across the fold, dropping regular-only tabs when compact.
				if newValue == .compact {
					compactTab = regularSection.appearsAsCompactTab ? regularSection : .account
				} else {
					regularSection = compactTab
				}
			}
			.onChange(of: sizeClass, initial: true) { _, newValue in
				// A restored regular-only tab cannot show in the compact tab bar.
				if newValue == .compact, !compactTab.appearsAsCompactTab {
					compactTab = .account
				}
			}
		#endif
	}
}

/// Account, with links to Members and Usage only when they are not already listed beside it.
private struct AccountTab: View {
	var body: some View {
		NavigationStack {
			accountView
				.navigationDestination(for: AppSection.self) { section in
					switch section {
					case .members: MembersView()
					case .usage: UsageView()
					default: EmptyView()
					}
				}
		}
	}

	@ViewBuilder
	private var accountView: some View {
		#if os(iOS)
			CompactAwareAccountView()
		#else
			AccountView()
		#endif
	}
}

#if os(iOS)
	/// Compact width hides the Members and Usage tabs, so Account links to them there.
	private struct CompactAwareAccountView: View {
		@Environment(\.horizontalSizeClass) private var sizeClass

		var body: some View {
			AccountView(showsOrgPages: sizeClass == .compact)
		}
	}

	extension View {
		/// iOS 27 lets an iPhone opt into the tab sidebar when the display offers room for one (such as
		/// iPhone Duo's inner display), while iPadOS uses `.defaultAdaptableTabBarPlacement(.sidebar)` to
		/// start with the adaptable sidebar visible rather than a floating top tab bar.
		@ViewBuilder
		func sidebarFirstTabBarPlacement() -> some View {
			#if DEBUG
				// Screenshots of one chat keep the top tab bar, so the sidebar does not cover it in portrait.
				if UserDefaults.standard.string(forKey: "HareSelectAgent") != nil {
					self.defaultAdaptableTabBarPlacement(.tabBar)
				} else {
					sidebarPlacement()
				}
			#else
				sidebarPlacement()
			#endif
		}

		@ViewBuilder
		private func sidebarPlacement() -> some View {
			#if compiler(>=6.4)
				if #available(iOS 27.0, *) {
					self
						.defaultAdaptableTabBarPlacement(.sidebar)
						.defaultTabBarPlacement(.sidebar)
				} else {
					self.defaultAdaptableTabBarPlacement(.sidebar)
				}
			#else
				self.defaultAdaptableTabBarPlacement(.sidebar)
			#endif
		}
	}
#endif

extension View {
	/// Registers the chat destination for pushed `Agent.ID` navigation links.
	func agentDestination() -> some View {
		modifier(AgentDestination())
	}
}

private struct AgentDestination: ViewModifier {
	func body(content: Content) -> some View {
		content.navigationDestination(for: Agent.ID.self) { AgentDestinationView(id: $0) }
	}
}

/// A pushed agent's chat. It pops itself once its agent is gone, so deleting one from its own settings
/// goes back to the list.
private struct AgentDestinationView: View {
	let id: Agent.ID
	@Environment(AppModel.self) private var model
	@Environment(\.dismiss) private var dismiss
	#if os(iOS)
		@Environment(\.horizontalSizeClass) private var sizeClass
	#endif

	private var agent: Agent? { model.agents.first { $0.id == id } }

	var body: some View {
		Group {
			if let agent {
				ChatView(agent: agent)
					.focusedSceneValue(\.selectedAgentID, agent.id)
			} else if model.isLoadingAgents {
				ProgressView("Loading agent…")
			} else {
				ContentUnavailableView("Agent Not Found", systemImage: "person.crop.circle.badge.questionmark")
			}
		}
		#if os(iOS)
			// A phone gives the whole screen to the chat; the message field takes the tab bar's place.
			.toolbarVisibility(sizeClass == .compact ? .hidden : .automatic, for: .tabBar)
		#endif
		.onChange(of: agent == nil) { _, isGone in
			if isGone, !model.isLoadingAgents { dismiss() }
		}
	}
}
