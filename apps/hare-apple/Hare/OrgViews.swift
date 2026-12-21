import HareKit
import SwiftUI

/// Members and Usage aren't in `/api/v1` yet; both open the web page until they are.
struct MembersView: View {
	@Environment(AppModel.self) private var model

	var body: some View {
		WebOnlyView(
			title: "Members", systemImage: "person.3",
			description: "Invite people and change roles on the web for now.",
			url: model.webURL.appending(path: "members")
		)
	}
}

struct UsageView: View {
	@Environment(AppModel.self) private var model

	var body: some View {
		WebOnlyView(
			title: "Usage", systemImage: "chart.bar",
			description: "Balance, spend and caps are on the web for now.",
			url: model.webURL.appending(path: "usage")
		)
	}
}

private struct WebOnlyView: View {
	let title: LocalizedStringKey
	let systemImage: String
	let description: LocalizedStringKey
	let url: URL

	var body: some View {
		ContentUnavailableView {
			Label(title, systemImage: systemImage)
		} description: {
			Text(description)
		} actions: {
			Link("Open on the Web", destination: url)
		}
		.navigationTitle(title)
	}
}

/// The signed-in user, the org switcher, the org's pages and sign-out. The Mac shows it in Settings.
struct AccountView: View {
	/// iPhone: link to Members and Usage, which the iPad and Mac sidebar lists itself.
	var showsOrgPages = false
	@Environment(AppModel.self) private var model

	var body: some View {
		Form {
			if let user = model.user {
				Section {
					LabeledContent("Name", value: user.name)
					LabeledContent("Email", value: user.email)
				}
			}
			Section("Organization") {
				OrgPicker()
				if let org = model.selectedOrg {
					LabeledContent("Your Role", value: org.role.rawValue.capitalized)
				}
				if showsOrgPages {
					ForEach([AppSection.members, .usage], id: \.self) { page in
						NavigationLink(value: page) {
							Label(page.title, systemImage: page.systemImage)
						}
					}
				}
			}
			Section {
				Button("Sign Out", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
					Task { await model.signOut() }
				}
			}
		}
		.formStyle(.grouped)
		.navigationTitle("Account")
	}
}
