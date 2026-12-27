import HareKit
import SwiftUI

@main
struct HareWatchApp: App {
	@State private var model = AppModel(client: HareLaunch.client, webURL: HareLaunch.baseURL, cache: HareLaunch.cache)

	var body: some Scene {
		WindowGroup {
			CompanionRootView {
				WatchMainView()
			}
			.environment(model)
		}
	}
}

private struct WatchMainView: View {
	@Environment(AppModel.self) private var model
	@State private var path: [Agent.ID] = []

	var body: some View {
		NavigationStack(path: $path) {
			AgentListView()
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
		#if DEBUG
			// Screenshots: `-HareSelectAgent <id>` opens that agent once its org's agents load.
			.onChange(of: model.agents, initial: true) { _, agents in
				guard path.isEmpty, let id = UserDefaults.standard.string(forKey: "HareSelectAgent"),
					agents.contains(where: { $0.id == id })
				else { return }
				path = [id]
			}
		#endif
	}
}
