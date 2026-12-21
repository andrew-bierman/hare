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
						Task { await model.signOut() }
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
		.alert(
			"Something Went Wrong",
			isPresented: Binding(
				get: { model.errorMessage != nil },
				set: { if !$0 { model.errorMessage = nil } }
			)
		) {
			Button("OK") {}
		} message: {
			Text(model.errorMessage ?? "")
		}
	}
}

#Preview {
	let model = AppModel(client: StubHareClient(signedIn: true))
	return MainSplitView()
		.environment(model)
		.task { await model.restore() }
}
