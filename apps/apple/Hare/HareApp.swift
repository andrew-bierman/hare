import HareKit
import SwiftUI

@main
struct HareApp: App {
	/// One model for every scene in the process, so they share a sign-in and its token refreshes.
	static let model: AppModel = {
		let model = AppModel(client: HareLaunch.client, webURL: HareLaunch.baseURL, cache: HareLaunch.cache)
		#if os(iOS)
			model.makeSystemCall = { CallKitCall(agentName: $0) }
		#endif
		return model
	}()
	@State private var model = HareApp.model

	var body: some Scene {
		WindowGroup {
			RootView()
				.environment(model)
				// Siri learns the agent names that "Call … in Hare" can take from here.
				.onChange(of: model.agents.map(\.name)) { HareShortcuts.updateAppShortcutParameters() }
				.onOpenURL { url in
					_ = model.handleIncomingURL(url)
				}
				.task {
					await model.restore()
				}
		}
		#if os(macOS)
			// Room for the sidebar, the list, a chat and its settings side by side.
			.defaultSize(width: 1180, height: 760)
		#endif
		.commands {
			SidebarCommands()
			InspectorCommands()
			HareCommands(model: model)
		}
		WindowGroup(id: "agent", for: Agent.ID.self) { $agentID in
			RootView(agentID: agentID)
				.environment(model)
				.onOpenURL { url in
					_ = model.handleIncomingURL(url)
				}
				.task {
					await model.restore()
				}
		}
		#if os(macOS)
			.defaultSize(width: 640, height: 760)
		#endif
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

/// Menu bar and keyboard shortcuts: new chat window, refresh, and switching organizations.
private struct HareCommands: Commands {
	let model: AppModel
	@FocusedValue(\.selectedAgentID) private var selectedAgentID
	@Environment(\.openWindow) private var openWindow
	@Environment(\.supportsMultipleWindows) private var supportsMultipleWindows

	var body: some Commands {
		CommandGroup(after: .newItem) {
			if supportsMultipleWindows {
				Button("Open Chat in New Window") {
					if let selectedAgentID {
						openWindow(id: "agent", value: selectedAgentID)
					}
				}
				.keyboardShortcut("o", modifiers: [.command, .shift])
				.disabled(!model.isSignedIn || selectedAgentID == nil)
			}
		}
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
			if model.isDemoMode {
				Button("Exit Demo") { model.exitDemoMode() }
			} else {
				Button("Sign Out") { Task { await model.signOut() } }
					.disabled(!model.isSignedIn)
			}
		}
	}
}
