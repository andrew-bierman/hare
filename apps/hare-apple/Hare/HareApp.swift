import HareKit
import SwiftUI

@main
struct HareApp: App {
	@State private var model = AppModel(client: HareApp.client, webURL: HareApp.baseURL)

	/// `-HareStubData YES` (Debug only) runs on `StubHareClient`'s sample data, for screenshots and UI work.
	/// `-HareStubMcpServers YES` adds connected apps, and `-HareStubDeleteAccountFails YES` refuses deletion.
	/// `-HareStubActivity sample` fills Home with a busy week; `unsupported` acts as a server without activity.
	/// `-HareStubFirstReplyFails YES` fails the first reply in a thread; a retry works.
	static var client: any HareClient {
		#if DEBUG
			let defaults = UserDefaults.standard
			if defaults.bool(forKey: "HareStubData") {
				return StubHareClient(
					signedIn: true,
					deleteAccountFails: defaults.bool(forKey: "HareStubDeleteAccountFails"),
					mcpServers: defaults.bool(forKey: "HareStubMcpServers") ? StubHareClient.sampleMcpServers : [],
					activity: defaults.string(forKey: "HareStubActivity").flatMap(StubActivity.init(rawValue:)) ?? .empty,
					firstReplyFails: defaults.bool(forKey: "HareStubFirstReplyFails"))
			}
		#endif
		return APIClient(baseURL: baseURL)
	}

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
				.task {
					await model.restore()
					#if DEBUG
						// Screenshots: `-HareSelectAgent <id>` opens that agent's chat.
						if let id = UserDefaults.standard.string(forKey: "HareSelectAgent") { model.selectedAgentID = id }
					#endif
				}
		}
		.commands {
			SidebarCommands()
			InspectorCommands()
			HareCommands(model: model)
		}
		#if os(macOS)
			Settings {
				if model.isSignedIn {
					AccountView()
						.frame(width: 420)
						.environment(model)
				} else {
					ContentUnavailableView("Not Signed In", systemImage: "person.crop.circle")
						.frame(width: 420, height: 240)
				}
			}
		#endif
	}
}

/// Menu bar and keyboard shortcuts: refresh, and switching organizations.
private struct HareCommands: Commands {
	let model: AppModel

	var body: some Commands {
		CommandGroup(after: .sidebar) {
			Button("Refresh") { Task { await model.refresh() } }
				.keyboardShortcut("r")
				.disabled(!model.isSignedIn)
		}
		CommandMenu("Organization") {
			ForEach(Array(model.orgs.prefix(9).enumerated()), id: \.element.id) { index, org in
				Toggle(org.name, isOn: Binding(
					get: { model.selectedOrgID == org.id },
					set: { if $0 { model.selectedOrgID = org.id } }
				))
				.keyboardShortcut(KeyEquivalent(Character("\(index + 1)")), modifiers: [.command, .control])
			}
			if !model.orgs.isEmpty { Divider() }
			Button("Sign Out") { Task { await model.signOut() } }
				.disabled(!model.isSignedIn)
		}
	}
}
