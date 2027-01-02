import HareKit
import HareUI
import SwiftUI

/// The signed-in user, the org switcher, the org's pages and sign-out. The Mac shows it in Settings.
struct AccountView: View {
	/// iPhone: link to Members and Usage, which the iPad and Mac sidebar lists itself.
	var showsOrgPages = false
	@Environment(AppModel.self) private var model
	@State private var showsDeleteConfirmation = false
	@State private var isDeletingAccount = false
	@State private var deleteError: String?
	/// Set once the server says the account is closed and being deleted: all that is left is to sign out.
	@State private var closingMessage: String?
	@State private var showsNotificationPreferences = false
	@State private var showsJoinInviteSheet = false
	@State private var unlinkingAccountID: String?
	@State private var linkedAccountError: String?
	#if os(iOS)
		@AppStorage(HandsFreeCall.lockedCallsKey) private var allowsLockedCalls = false
	#endif
	@Environment(\.openURL) private var openURL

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
					LabeledContent("Your Role", value: org.role.memberLabel)
				}
				if showsOrgPages {
					ForEach([AppSection.members, .usage], id: \.self) { page in
						NavigationLink(value: page) {
							Label(page.title, systemImage: page.systemImage)
						}
					}
				}
				Button("Join via Invite Link…", systemImage: "link.badge.plus") {
					showsJoinInviteSheet = true
				}
				.accessibilityIdentifier("joinViaInviteButton")
			}
			Section("Privacy") {
				Text(AIDataSharingConsent.disclosure)
				Text(AIDataSharingConsent.providerTerms)
					.foregroundStyle(.secondary)
				Link("Privacy Policy", destination: model.webURL.appending(path: "privacy"))
					.accessibilityIdentifier("accountPrivacyPolicyLink")
			}
			Section("Authorized Apps") {
				NavigationLink {
					AccountConnectedAppsView()
				} label: {
					Label("Connected Apps", systemImage: "powerplug")
				}
				.accessibilityIdentifier("accountConnectedAppsLink")
			}
			Section {
				if let error = model.linkedAccountsError, model.linkedAccounts.isEmpty {
					HareInlineErrorView(error) {
						Task { await model.loadLinkedAccounts() }
					}
				} else if !model.hasLoadedLinkedAccounts && model.linkedAccounts.isEmpty {
					LoadingRow(title: "Loading linked sign-in methods…")
				} else if model.linkedAccounts.isEmpty {
					Text("No sign-in methods linked yet.")
						.foregroundStyle(.secondary)
				} else {
					let isLastMethod = model.linkedAccounts.count <= 1
					ForEach(model.linkedAccounts) { account in
						LabeledContent {
							if unlinkingAccountID == account.id {
								ProgressView()
									.controlSize(.small)
									.accessibilityLabel("Unlinking \(account.providerDisplayName)")
							} else {
								Button("Unlink") {
									Task { await unlink(account) }
								}
								.disabled(isLastMethod || unlinkingAccountID != nil)
								.accessibilityIdentifier("unlinkAccountButton-\(account.providerId)")
							}
						} label: {
							Label(account.providerDisplayName, systemImage: account.providerSystemImage)
						}
					}
				}
				if let linkedAccountError {
					HareInlineErrorView(linkedAccountError)
				}
				Button("Manage or Link on Web", systemImage: "safari") {
					openURL(model.webURL.appending(path: "account"))
				}
				.accessibilityIdentifier("manageLinkedAccountsWebButton")
			} header: {
				Text("Linked Sign-In Methods")
			} footer: {
				Text("Sign-in methods connected to your account. Keep at least one so you can get back in.")
			}
			Section("Notifications") {
				Button("Notification Preferences", systemImage: "bell.badge") {
					showsNotificationPreferences = true
				}
				.accessibilityIdentifier("notificationPreferencesButton")
			}
			#if os(iOS)
				Section {
					Toggle("Start Calls While Locked", isOn: $allowsLockedCalls)
						.accessibilityIdentifier("lockedCallsToggle")
				} header: {
					Text("Siri Calls")
				} footer: {
					Text(
						"Lets Siri start a call without unlocking, such as in a car. Anyone holding this iPhone or iPad can then talk to your agents."
					)
				}
			#endif
			Section("Support") {
				NavigationLink {
					SupportView()
				} label: {
					Label("Help & Support", systemImage: "questionmark.circle")
				}
				.accessibilityIdentifier("supportLink")
			}
			if model.isPlatformAdmin {
				Section("Administration") {
					NavigationLink {
						AdminView()
					} label: {
						Label("Platform Admin", systemImage: "shield.lefthalf.filled")
					}
					.accessibilityIdentifier("platformAdminLink")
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
					if let closingMessage {
						Text(closingMessage)
							.accessibilityIdentifier("accountClosingMessage")
						Button("Sign Out") {
							Task { await model.signOut() }
						}
						.accessibilityIdentifier("accountClosingSignOutButton")
					} else {
					Button(role: .destructive) {
						deleteError = nil
						showsDeleteConfirmation = true
					} label: {
						Label(isDeletingAccount ? "Deleting…" : "Delete Account", systemImage: "trash")
					}
					.disabled(isDeletingAccount)
					.accessibilityIdentifier("deleteAccountButton")
					if let deleteError {
						HareInlineErrorView(deleteError)
							.accessibilityIdentifier("deleteAccountError")
					}
					}
				} footer: {
					Text("Deletes your account, your chats and every organization only you belong to. Organizations with other members stay with them. Billing records are kept, without your name, email or anything you wrote.")
				}
			}
		}
		.formStyle(.grouped)
		.readableListWidth()
		.navigationTitle("Account")
		.task {
			async let admin: Void = model.checkPlatformAdmin()
			async let linked: Void = model.loadLinkedAccounts()
			_ = await (admin, linked)
		}
		.sheet(isPresented: $showsNotificationPreferences) {
			NotificationPreferencesSheet()
		}
		.sheet(isPresented: $showsJoinInviteSheet) {
			JoinInviteSheet {
				showsJoinInviteSheet = false
			}
			.environment(model)
		}
		.alert("Delete Account?", isPresented: $showsDeleteConfirmation) {
			Button("Delete Account", role: .destructive) {
				Task { await deleteAccount() }
			}
			Button("Cancel", role: .cancel) {}
		} message: {
			Text("This permanently deletes your account, your chats, and every organization only you belong to, with its agents, files, memory, skills, schedules, webhooks and keys. It cannot be undone.\n\nOrganizations with other members stay, with their agents but without your chats, the webhooks that send to you, or the invitations you sent. If you are the only owner, another member becomes owner.\n\nWe keep billing records: amounts, dates, models, usage and internal IDs. They do not include your name, email or anything you wrote. The privacy policy at hare.biermancollective.com/privacy lists everything we keep.")
		}
		.sensoryFeedback(.error, trigger: deleteError) { _, error in
			error != nil
		}
		.sensoryFeedback(.error, trigger: linkedAccountError) { _, error in
			error != nil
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
			if let closing = AppModel.closingAccountMessage(error) {
				closingMessage = closing
			} else {
				deleteError = error.localizedDescription
			}
		}
	}

	@MainActor
	private func unlink(_ account: LinkedAccount) async {
		guard unlinkingAccountID == nil else { return }
		linkedAccountError = nil
		unlinkingAccountID = account.id
		defer { unlinkingAccountID = nil }
		do {
			try await model.unlinkAccount(accountId: account.id)
		} catch {
			linkedAccountError = error.localizedDescription
		}
	}
}

private struct LoadingRow: View {
	let title: LocalizedStringKey

	var body: some View {
		HStack(spacing: 8) {
			ProgressView().controlSize(.small)
			Text(title).foregroundStyle(.secondary)
		}
		.frame(maxWidth: .infinity, alignment: .center)
		.padding(.vertical, 4)
	}
}
