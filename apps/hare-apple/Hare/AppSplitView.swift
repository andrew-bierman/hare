import HareKit
import SwiftUI

/// iPad and Mac: sidebar (Home, Agents, Organization), the section's list, and the chat in the detail column.
struct AppSplitView: View {
	@Environment(AppModel.self) private var model
	@SceneStorage("section") private var section: AppSection = .agents

	var body: some View {
		@Bindable var model = model
		NavigationSplitView {
			List(selection: Binding($section)) {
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
		} content: {
			switch section {
			case .home: HomeView(selection: $model.selectedAgentID)
			case .agents: AgentsList(selection: $model.selectedAgentID)
			case .members: MembersView()
			case .usage: UsageView()
			case .account: AccountView()
			}
		} detail: {
			NavigationStack {
				if let agent = model.selectedAgent {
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
	}
}
