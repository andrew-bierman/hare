import HareKit
import SwiftUI

/// iOS shell: Home, Agents and Account tabs (Members and Usage join in the regular-width sidebar),
/// each owning its navigation container. `.sidebarAdaptable` keeps one container across the compact tab
/// bar and the regular-width sidebar on iPad and iPhone Duo's inner display, so a fold or resize preserves
/// selection and navigation state. A chat pushed in compact width records its agent in the model so it stays
/// open in `AgentSplitView`'s detail column after an unfold.
///
/// Home and Agents use `AgentSplitView`, whose `NavigationSplitView` collapses to a single column on
/// compact width and shows the list beside the chat on large displays. Safe areas, the Duo fold and its
/// camera regions are left to the system containers; no `GeometryProxy.safeAreaInsets` math is applied.
struct AppTabView: View {
	#if os(iOS)
		@Environment(AppModel.self) private var model
		@Environment(\.horizontalSizeClass) private var sizeClass
	#endif
	/// Compact and regular width keep the keys they had before the shells merged, so a restored
	/// selection survives the upgrade and each layout keeps its old default (Home vs. Agents).
	@SceneStorage("tab") private var compactTab: AppSection = .home
	@SceneStorage("section") private var regularSection: AppSection = .agents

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
				AgentSplitView { selection in
					HomeView(selection: selection)
				}
			}
			Tab(AppSection.agents.title, systemImage: AppSection.agents.systemImage, value: .agents) {
				AgentSplitView { selection in
					AgentsList(selection: selection)
				}
			}
			#if os(iOS)
				// Compact iPhone keeps its three tabs; Members and Usage stay in the regular-width
				// sidebar and remain reachable from Account whenever compact width hides them.
				if sizeClass != .compact {
					TabSection("Organization") {
						Tab(AppSection.members.title, systemImage: AppSection.members.systemImage, value: .members) {
							NavigationStack { MembersView() }
						}
						Tab(AppSection.usage.title, systemImage: AppSection.usage.systemImage, value: .usage) {
							NavigationStack { UsageView() }
						}
					}
				}
			#endif
			Tab(AppSection.account.title, systemImage: AppSection.account.systemImage, value: .account) {
				AccountTab()
			}
		}
		#if os(iOS)
			.tabViewStyle(.sidebarAdaptable)
			.sidebarFirstTabBarPlacement()
			// System tab-sidebar header; the compact tab bar ignores it.
			.tabViewSidebarHeader {
				Text("Hare").font(.headline)
			}
			.onChange(of: model.selectedAgentID) { _, agentID in
				// An agent selected from outside the lists needs a tab that shows its chat.
				if agentID != nil, !currentTab.listsAgents, sizeClass != .compact {
					select(.agents)
				}
			}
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
			if #available(iOS 27.0, *) {
				SidebarAwareAccountView()
			} else {
				CompactAwareAccountView()
			}
		#else
			AccountView()
		#endif
	}
}

#if os(iOS)
	/// iOS 27 reports whether a tab sidebar is available, rather than inferring it from size class.
	/// Compact width also shows the links because it hides the Members and Usage tabs.
	@available(iOS 27.0, *)
	private struct SidebarAwareAccountView: View {
		@Environment(\.isTabViewSidebarAvailable) private var sidebarAvailable
		@Environment(\.horizontalSizeClass) private var sizeClass

		var body: some View {
			AccountView(showsOrgPages: sizeClass == .compact || !sidebarAvailable)
		}
	}

	/// iOS 18–26 have no `isTabViewSidebarAvailable`; compact width is the only case without a sidebar.
	private struct CompactAwareAccountView: View {
		@Environment(\.horizontalSizeClass) private var sizeClass

		var body: some View {
			AccountView(showsOrgPages: sizeClass == .compact)
		}
	}

	extension View {
		/// iOS 27 lets an iPhone opt into the tab sidebar when the display offers room for one (such as
		/// iPhone Duo's inner display). iPadOS ignores this placement and keeps its adaptable sidebar;
		/// earlier systems fall back to the default tab bar on compact iPhone and sidebar on iPad.
		@ViewBuilder
		func sidebarFirstTabBarPlacement() -> some View {
			if #available(iOS 27.0, *) {
				self.defaultTabBarPlacement(.sidebar)
			} else {
				self
			}
		}
	}
#endif

extension View {
	/// Registers the chat destination only while the shell is collapsed to a single compact column.
	/// On regular width the list drives the detail column through its selection binding instead.
	func agentDestination(when enabled: Bool) -> some View {
		modifier(AgentDestination(enabled: enabled))
	}
}

private struct AgentDestination: ViewModifier {
	let enabled: Bool
	@Environment(AppModel.self) private var model

	@ViewBuilder
	func body(content: Content) -> some View {
		if enabled {
			content.navigationDestination(for: Agent.ID.self) { id in
				if let agent = model.agents.first(where: { $0.id == id }) {
					ChatView(agent: agent)
						.onAppear {
							// Compact pushes the chat in the list's stack; recording it here lets an unfold
							// keep the open chat in the regular-width detail column.
							if model.selectedAgentID != id { model.selectedAgentID = id }
						}
				} else {
					ContentUnavailableView("Agent Not Found", systemImage: "person.crop.circle.badge.questionmark")
				}
			}
		} else {
			content
		}
	}
}
