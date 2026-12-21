import HareKit
import SwiftUI

/// Sign-in until there is a session, then orgs → agents → chat.
struct RootView: View {
	@Environment(AppModel.self) private var model

	var body: some View {
		if model.isSignedIn {
			MainSplitView()
		} else {
			SignInView()
		}
	}
}

struct MainSplitView: View {
	@Environment(AppModel.self) private var model

	var body: some View {
		@Bindable var model = model
		NavigationSplitView {
			List(model.orgs, selection: $model.selectedOrgID) { org in
				Text(org.name)
			}
			.navigationTitle("Organizations")
			.toolbar {
				ToolbarItem {
					Button("Sign Out", systemImage: "rectangle.portrait.and.arrow.right") {
						model.signOut()
					}
				}
			}
		} content: {
			AgentsList()
		} detail: {
			if let agent = model.selectedAgent {
				ChatView(agent: agent)
			} else {
				ContentUnavailableView("Select an Agent", systemImage: "bubble.left.and.bubble.right")
			}
		}
		.task(id: model.selectedOrgID) {
			await model.loadAgents()
		}
	}
}

#Preview {
	let model = AppModel(client: StubHareClient())
	return MainSplitView()
		.environment(model)
		.task { await model.signIn() }
}
