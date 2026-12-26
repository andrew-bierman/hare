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
			description: "Balance, spend, caps and your own provider keys are on the web for now.",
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
				.accessibilityIdentifier("openOnWebLink")
		}
		.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
		.frame(maxWidth: .infinity)
		.navigationTitle(title)
	}
}

/// The signed-in user, the org switcher, the org's pages and sign-out. The Mac shows it in Settings.
struct AccountView: View {
	/// iPhone: link to Members and Usage, which the iPad and Mac sidebar lists itself.
	var showsOrgPages = false
	@Environment(AppModel.self) private var model
	@State private var showsDeleteConfirmation = false
	@State private var isDeletingAccount = false
	@State private var deleteError: String?

	var body: some View {
		Form {
			if model.isDemoMode {
				Section {
					Label {
						Text("Demo Mode")
					} icon: {
						Image(systemName: "sparkles")
							.foregroundStyle(.tint)
					}
					.accessibilityIdentifier("demoModeBadge")
				} footer: {
					Text("You are exploring Hare with sample organizations, agents, and conversations.")
				}
			}
			if let user = model.user {
				Section {
					LabeledContent("Name", value: user.name)
					LabeledContent("Email", value: user.email)
				}
			}
			Section("Organization") {
				OrgPicker()
					.accessibilityIdentifier("orgPicker")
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
			if model.isDemoMode {
				Section {
					Button("Exit Demo", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
						model.exitDemoMode()
					}
					.accessibilityIdentifier("exitDemoButton")
				}
			} else {
				Section {
					Button("Sign Out", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
						Task { await model.signOut() }
					}
					.disabled(isDeletingAccount)
					.accessibilityIdentifier("signOutButton")
				}
				Section {
					Button(role: .destructive) {
						deleteError = nil
						showsDeleteConfirmation = true
					} label: {
						Label(isDeletingAccount ? "Deleting…" : "Delete Account", systemImage: "trash")
					}
					.disabled(isDeletingAccount)
					.accessibilityIdentifier("deleteAccountButton")
					if let deleteError {
						Label(deleteError, systemImage: "exclamationmark.triangle")
							.foregroundStyle(.red)
							.accessibilityIdentifier("deleteAccountError")
					}
				} footer: {
					Text("Deleting your account is permanent. Your personal organizations and their data are removed; shared organizations stay with their other members.")
				}
			}
		}
		.formStyle(.grouped)
		.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
		.frame(maxWidth: .infinity)
		.navigationTitle("Account")
		.alert("Delete Account?", isPresented: $showsDeleteConfirmation) {
			Button("Delete Account", role: .destructive) {
				Task { await deleteAccount() }
			}
			Button("Cancel", role: .cancel) {}
		} message: {
			Text("This permanently deletes your account and cannot be undone. Organizations you own personally, with their data, will be deleted; shared organizations remain available to their other members.")
		}
	}

	@MainActor
	private func deleteAccount() async {
		guard !isDeletingAccount else { return }
		isDeletingAccount = true
		deleteError = nil
		defer { isDeletingAccount = false }
		do {
			try await model.deleteAccount()
		} catch {
			deleteError = error.localizedDescription
		}
	}
}
