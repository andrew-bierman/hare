import HareKit
import SwiftUI

@main
struct HareApp: App {
	@State private var model = AppModel(client: StubHareClient())

	var body: some Scene {
		WindowGroup {
			RootView()
				.environment(model)
		}
	}
}
