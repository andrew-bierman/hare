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
	/// When true, this window shows only the dedicated agent's chat without the navigation shell.
	private let isAgentWindow: Bool
	private let agentID: Agent.ID?
	@Environment(AppModel.self) private var model

	init() {
		self.isAgentWindow = false
		self.agentID = nil
	}

	init(agentID: Agent.ID?) {
		self.isAgentWindow = true
		self.agentID = agentID
	}

	var body: some View {
		if model.isSignedIn {
			if isAgentWindow {
				AgentWindowView(agentID: agentID)
					.task(id: model.selectedOrgID) {
						await model.loadAgents()
					}
					.sharedAppPresentations()
			} else {
				MainView()
			}
		} else {
			SignInView()
		}
	}
}

private struct AgentWindowView: View {
	let agentID: Agent.ID?
	@Environment(AppModel.self) private var model

	private var agent: Agent? {
		guard let agentID else { return nil }
		return model.agents.first { $0.id == agentID }
	}

	var body: some View {
		NavigationStack {
			if let agent {
				ChatView(agent: agent)
					.id(agent.id)
			} else if model.isLoadingAgents {
				ProgressView("Loading agent…")
			} else {
				ContentUnavailableView(
					"Agent Not Found",
					systemImage: "person.crop.circle.badge.questionmark",
					description: Text("This agent is not in the selected organization.")
				)
			}
		}
		.focusedSceneValue(\.selectedAgentID, agent?.id)
	}
}

extension FocusedValues {
	@Entry var selectedAgentID: Agent.ID?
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
		.sharedAppPresentations()
	}
}

extension View {
	/// The call sheet, invite sheet and error alert are app-wide state: one window presents each.
	func sharedAppPresentations() -> some View {
		modifier(SharedAppPresentations())
	}
}

private enum Presentation: CaseIterable {
	case call, invite, error
}

/// The window that is active when a presentation turns on keeps it until it turns off or the window
/// closes, so switching windows neither duplicates nor dismisses it.
private struct SharedAppPresentations: ViewModifier {
	@MainActor private static var owners: [Presentation: UUID] = [:]

	@Environment(AppModel.self) private var model
	@Environment(\.appearsActive) private var appearsActive
	@State private var windowID = UUID()
	@State private var owned: Set<Presentation> = []

	private var pending: Set<Presentation> {
		var pending: Set<Presentation> = []
		if model.isCallSheetPresented && model.activeCall != nil { pending.insert(.call) }
		if model.pendingInviteID != nil { pending.insert(.invite) }
		if model.errorMessage != nil { pending.insert(.error) }
		return pending
	}

	private func claim() {
		for kind in Presentation.allCases {
			if !pending.contains(kind) {
				if Self.owners[kind] == windowID { Self.owners[kind] = nil }
			} else if appearsActive, Self.owners[kind] == nil {
				Self.owners[kind] = windowID
			}
		}
		owned = Set(Presentation.allCases.filter { Self.owners[$0] == windowID })
	}

	private func isPresented(_ kind: Presentation, dismiss: @escaping () -> Void) -> Binding<Bool> {
		Binding(
			get: { owned.contains(kind) && pending.contains(kind) },
			set: { if !$0 { dismiss() } }
		)
	}

	func body(content: Content) -> some View {
		content
			.onChange(of: pending, initial: true) { claim() }
			.onChange(of: appearsActive) { claim() }
			.onDisappear {
				Self.owners = Self.owners.filter { $0.value != windowID }
				owned = []
			}
			.sheet(isPresented: isPresented(.call) { model.dismissCallSheet() }) {
				if let active = model.activeCall {
					CallSheet(voice: active.session, agentName: active.agent.name)
				}
			}
			.sheet(isPresented: isPresented(.invite) { model.pendingInviteID = nil }) {
				if let invitationID = model.pendingInviteID {
					JoinInviteSheet(initialInviteID: invitationID, isDeepLink: true) {
						model.pendingInviteID = nil
					}
					.environment(model)
				}
			}
			.alert("Something Went Wrong", isPresented: isPresented(.error) { model.errorMessage = nil }) {
				Button("OK") {}
			} message: {
				Text(model.errorMessage ?? "")
			}
			.hareSensoryFeedback(.error, trigger: owned.contains(.error)) { _, isShown in
				isShown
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
