import HareKit
import SwiftUI

/// iPad and Mac: a sidebar (Home, Agents, Organization) beside the selected section. Home and Agents get
/// a list column and the chat in the detail column; the other sections have no agent to show, so they
/// drop the list column and fill the detail themselves.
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
			if section == .home {
				HomeView(selection: $model.selectedAgentID)
			} else {
				AgentsList(selection: $model.selectedAgentID)
			}
		} detail: {
			NavigationStack {
				if let agent = model.selectedAgent {
					ChatView(agent: agent)
				} else {
					ContentUnavailableView(
						"Select an Agent", systemImage: "bubble.left.and.bubble.right",
						description: Text("Choose an agent to start chatting.")
					)
				}
			}
			// A new stack for each agent, so its bar never keeps the last screen's title and buttons.
			.id(model.selectedAgent?.id)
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
			}
		}
	}
}

private extension AppSection {
	/// Sections that list agents and open the selected one's chat beside the list.
	var listsAgents: Bool {
		switch self {
		case .home, .agents: true
		case .members, .usage, .account: false
		}
	}
}
