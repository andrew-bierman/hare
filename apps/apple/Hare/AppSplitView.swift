import HareKit
import HareUI
import SwiftUI

/// Mac: a sidebar (Home, Agents, Organization) beside the selected section. Home and Agents get a list
/// column and the chat in the detail column; the other sections have no agent to show, so they drop the
/// list column and fill the detail themselves.
///
/// Safe areas and the window's full-size content are left to `NavigationSplitView` and `NavigationStack`;
/// nothing here subtracts or reapplies `GeometryProxy.safeAreaInsets`.
struct AppSplitView: View {
	@Environment(AppModel.self) private var model
	@SceneStorage("section") private var section: AppSection = .agents
	/// Held here so it outlives the switch between the two layouts.
	@State private var columnVisibility: NavigationSplitViewVisibility = .automatic

	var body: some View {
		Group {
			if section.listsAgents {
				agentsLayout
			} else {
				pageLayout
			}
		}
		.onChange(of: model.selectedAgentID) { _, agentID in
			// An agent selected from outside the lists needs a layout that shows its chat.
			if agentID != nil, !section.listsAgents { section = .agents }
		}
		.hareSensoryFeedback(.selection, trigger: section)
		#if DEBUG
			// Screenshots: `-HareSection home` opens Home, and `-HareShowSettings YES` hides both sidebars
			// so the chat and the inspector have room.
			.onAppear {
				if UserDefaults.standard.string(forKey: "HareSection") == "home" { section = .home }
				if UserDefaults.standard.bool(forKey: "HareShowSettings") { columnVisibility = .detailOnly }
			}
		#endif
	}

	private var sidebarSelection: Binding<AppSection?> {
		Binding(
			get: { section },
			set: { selected in
				guard let selected else { return }
				// The other layout is a new split view: open it with the sidebar still showing.
				if selected.listsAgents != section.listsAgents { columnVisibility = .all }
				section = selected
			}
		)
	}

	private var agentsLayout: some View {
		@Bindable var model = model
		return NavigationSplitView(columnVisibility: $columnVisibility) {
			sidebar
		} content: {
			Group {
				if section == .home {
					HomeView(selection: $model.selectedAgentID)
				} else {
					AgentsList(selection: $model.selectedAgentID)
				}
			}
			// Narrow enough that the sidebar, list, chat and settings fit a 1024pt display.
			.navigationSplitViewColumnWidth(min: 240, ideal: 280)
		} detail: {
			NavigationStack {
				AgentChatDetail(agent: model.selectedAgent)
			}
		}
	}

	private var pageLayout: some View {
		NavigationSplitView(columnVisibility: $columnVisibility) {
			sidebar
		} detail: {
			NavigationStack {
				switch section {
				case .members: MembersView()
				case .usage: UsageView()
				case .account: AccountView()
				case .home, .agents: EmptyView()
				}
			}
		}
		// Beside the page, not over it, on a portrait iPad.
		.navigationSplitViewStyle(.balanced)
	}

	private var sidebar: some View {
		List(selection: sidebarSelection) {
			Label(AppSection.home.title, systemImage: AppSection.home.systemImage)
				.tag(AppSection.home)
			Label(AppSection.agents.title, systemImage: AppSection.agents.systemImage)
				.tag(AppSection.agents)
				.badge(model.agents.count)
			Section(model.selectedOrg?.name ?? "Organization") {
				ForEach([AppSection.members, .usage], id: \.self) { item in
					Label(item.title, systemImage: item.systemImage).tag(item)
				}
			}
			#if os(iOS)
				Section {
					Label(AppSection.account.title, systemImage: AppSection.account.systemImage)
						.tag(AppSection.account)
				}
			#endif
		}
		.navigationTitle("Hare")
		#if os(macOS)
			.navigationSplitViewColumnWidth(min: 180, ideal: 200)
		#endif
		.toolbar {
			ToolbarItem {
				Menu("Organization", systemImage: "building.2") {
					OrgPicker()
				}
				.disabled(model.orgs.count < 2)
				.accessibilityHint("Switch active organization.")
			}
		}
	}
}

/// A list column beside the selected agent's chat, used on macOS via `AppSplitView`.
struct AgentChatDetail: View {
	let agent: Agent?

	var body: some View {
		if let agent {
			// Resets ChatSession state when switching agents in the split-view detail column.
			ChatView(agent: agent)
				.id(agent.id)
		} else {
			ContentUnavailableView(
				"Select an Agent", systemImage: "bubble.left.and.bubble.right",
				description: Text("Choose an agent to start chatting.")
			)
		}
	}
}
