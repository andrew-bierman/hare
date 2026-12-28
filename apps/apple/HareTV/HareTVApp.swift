import HareKit
import SwiftUI
import UIKit

/// A read-only monitor for the wall: every agent's live state, and any one thread at reading distance.
@main
struct HareTVApp: App {
	@State private var model = AppModel(client: HareLaunch.client, webURL: HareLaunch.baseURL, cache: HareLaunch.cache)

	var body: some Scene {
		WindowGroup {
			CompanionRootView {
				TVMainView()
			}
			.environment(model)
		}
	}
}

private struct TVMainView: View {
	@Environment(AppModel.self) private var model

	var body: some View {
		NavigationStack {
			MonitorView()
		}
		// On the stack, not its screens: a push would otherwise turn it off as the monitor disappears.
		.onAppear { UIApplication.shared.isIdleTimerDisabled = true }
		.onDisappear { UIApplication.shared.isIdleTimerDisabled = false }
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
