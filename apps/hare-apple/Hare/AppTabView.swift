import HareKit
import SwiftUI

/// iPhone: Home, Agents and Account tabs, each with its own navigation stack.
struct AppTabView: View {
	@SceneStorage("tab") private var tab: AppSection = .home

	var body: some View {
		TabView(selection: $tab) {
			Tab(AppSection.home.title, systemImage: AppSection.home.systemImage, value: .home) {
				NavigationStack {
					HomeView(selection: nil)
						.agentDestination()
				}
			}
			Tab(AppSection.agents.title, systemImage: AppSection.agents.systemImage, value: .agents) {
				NavigationStack {
					AgentsList(selection: nil)
						.agentDestination()
				}
			}
			Tab(AppSection.account.title, systemImage: AppSection.account.systemImage, value: .account) {
				NavigationStack {
					AccountView(showsOrgPages: true)
						.navigationDestination(for: AppSection.self) { section in
							switch section {
							case .members: MembersView()
							case .usage: UsageView()
							default: EmptyView()
							}
						}
				}
			}
		}
	}
}

extension View {
	/// Pushes the chat for an agent row's `NavigationLink(value: agent.id)`.
	func agentDestination() -> some View {
		modifier(AgentDestination())
	}
}

private struct AgentDestination: ViewModifier {
	@Environment(AppModel.self) private var model

	func body(content: Content) -> some View {
		content.navigationDestination(for: Agent.ID.self) { id in
			if let agent = model.agents.first(where: { $0.id == id }) {
				ChatView(agent: agent)
					.onAppear { model.selectedAgentID = id }
			} else {
				ContentUnavailableView("Agent Not Found", systemImage: "person.crop.circle.badge.questionmark")
			}
		}
	}
}
