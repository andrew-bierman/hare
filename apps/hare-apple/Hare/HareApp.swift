import HareKit
import SwiftUI

@main
struct HareApp: App {
	@State private var model = AppModel(client: APIClient(baseURL: HareApp.baseURL))

	/// hare-web's origin. Override with the `HARE_BASE_URL` environment variable (Xcode scheme) or user
	/// default to sign in against a local hare-web; it must equal that server's `BETTER_AUTH_URL`.
	static var baseURL: URL {
		let override = ProcessInfo.processInfo.environment["HARE_BASE_URL"]
			?? UserDefaults.standard.string(forKey: "HARE_BASE_URL")
		return override.flatMap(URL.init(string:)) ?? URL(string: "https://hare.biermancollective.com")!
	}

	var body: some Scene {
		WindowGroup {
			RootView()
				.environment(model)
				.task { await model.restore() }
		}
	}
}
