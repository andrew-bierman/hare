import HareKit
import SwiftUI

/// Sign-in until there is a session, then the app: tabs on iPhone, a split view on iPad and Mac.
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

/// The top-level destinations, shared by the iPhone tabs and the iPad and Mac sidebar.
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

struct MainView: View {
	@Environment(AppModel.self) private var model
	#if os(iOS)
		@Environment(\.horizontalSizeClass) private var sizeClass
	#endif

	var body: some View {
		Group {
			#if os(iOS)
				if sizeClass == .compact {
					AppTabView()
				} else {
					AppSplitView()
				}
			#else
				AppSplitView()
			#endif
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
		}
	}
}

#Preview {
	let model = AppModel(client: StubHareClient(signedIn: true, activity: .sample))
	return MainView()
		.environment(model)
		.task { await model.restore() }
}
