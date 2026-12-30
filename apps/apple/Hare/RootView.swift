import HareKit
import HareUI
import SwiftUI

/// Sign-in until there is a session, then the app's adaptive navigation shell.
///
/// On iOS the shell is `AppTabView`: a `TabView` with `.sidebarAdaptable` that is a tab bar on compact
/// iPhone and a sidebar on iPad and iPhone Duo's inner display. On the Mac, `AppSplitView` is the window's
/// sidebar. Both leave safe areas, the iPhone Duo fold and its camera regions to the system containers
/// (`TabView`, `NavigationSplitView`, `NavigationStack`), so neither subtracts nor reapplies
/// `GeometryProxy.safeAreaInsets`.
struct RootView: View {
	@Environment(AppModel.self) private var model

	var body: some View {
		if model.isSignedIn {
			MainView()
		} else {
			SignInView()
		}
	}
}

/// The top-level destinations, shared by the iPhone tabs, the iPad sidebar and the Mac sidebar.
enum AppSection: String, Hashable, CaseIterable {
	case home, agents, members, usage, account

	var title: LocalizedStringKey {
		switch self {
		case .home: "Home"
		case .agents: "Agents"
		case .members: "Members"
		case .usage: "Usage"
		case .account: "Account"
		}
	}

	var systemImage: String {
		switch self {
		case .home: "house"
		case .agents: "person.2"
		case .members: "person.3"
		case .usage: "chart.bar"
		case .account: "person.crop.circle"
		}
	}
}

extension AppSection {
	/// Sections that list agents and open the selected one's chat beside the list.
	var listsAgents: Bool {
		switch self {
		case .home, .agents: true
		case .members, .usage, .account: false
		}
	}

	/// Sections that stay in the compact tab bar. Members and Usage are listed in the regular-width
	/// sidebar and stay reachable from Account whenever compact width hides those sidebar tabs.
	var appearsAsCompactTab: Bool {
		switch self {
		case .home, .agents, .account: true
		case .members, .usage: false
		}
	}
}

struct MainView: View {
	@Environment(AppModel.self) private var model

	var body: some View {
		Group {
			#if os(macOS)
				AppSplitView()
			#else
				// One container for compact and regular width: `TabView(.sidebarAdaptable)` morphs
				// between the compact tab bar and the regular-width sidebar without losing state.
				AppTabView()
			#endif
		}
		.task(id: model.selectedOrgID) {
			await model.loadAgents()
		}
		.sheet(
			isPresented: Binding(
				get: { model.isCallSheetPresented && model.activeCall != nil },
				set: { presented in
					if !presented { model.dismissCallSheet() }
				}
			)
		) {
			if let active = model.activeCall {
				CallSheet(voice: active.session, agentName: active.agent.name)
			}
		}
		.sheet(
			isPresented: Binding(
				get: { model.pendingInviteID != nil },
				set: { presented in
					if !presented { model.pendingInviteID = nil }
				}
			)
		) {
			if let invitationID = model.pendingInviteID {
				JoinInviteSheet(initialInviteID: invitationID, isDeepLink: true) {
					model.pendingInviteID = nil
				}
				.environment(model)
			}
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
		.hareSensoryFeedback(.error, trigger: model.errorMessage) { _, message in
			message != nil
		}
	}
}

/// Switches the organization everything else shows. Hidden with a single org.
struct OrgPicker: View {
	@Environment(AppModel.self) private var model

	var body: some View {
		@Bindable var model = model
		if model.orgs.count > 1 {
			Picker("Organization", systemImage: "building.2", selection: $model.selectedOrgID) {
				ForEach(model.orgs) { org in
					Text(org.name).tag(Optional(org.id))
				}
			}
			.hareSensoryFeedback(.selection, trigger: model.selectedOrgID) { old, new in
				old != nil && new != nil && old != new
			}
		}
	}
}

#Preview {
	let model = AppModel(client: StubHareClient(signedIn: true, activity: .sample))
	return MainView()
		.environment(model)
		.task { await model.restore() }
}
