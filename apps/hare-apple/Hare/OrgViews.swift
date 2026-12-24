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
	@State private var showsDeleteConfirmation = false
	@State private var isDeletingAccount = false
	@State private var deleteError: String?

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
					Label(deleteError, systemImage: "exclamationmark.triangle.fill")
						.foregroundStyle(.red)
						.accessibilityIdentifier("deleteAccountError")
				}
			} footer: {
				Text("Deleting your account is permanent. Your personal organizations and their data are removed; shared organizations stay with their other members.")
			}
		}
		.formStyle(.grouped)
		.navigationTitle("Account")
		.confirmationDialog("Delete Account?", isPresented: $showsDeleteConfirmation, titleVisibility: .visible) {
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
			try await AccountDeletion.perform(baseURL: model.webURL)
			await model.signOut()
		} catch {
			deleteError = error.localizedDescription
		}
	}
}

/// Calls `DELETE /api/v1/me` with the stored bearer token. Kept here so the Account screen owns the
/// whole flow without changing HareKit; on success it clears the stored tokens and the caller signs out.
private enum AccountDeletion {
	private struct ErrorBody: Decodable {
		let error: String?
		let message: String?
	}

	enum Failure: LocalizedError {
		case notSignedIn
		case server(String)
		case invalidResponse

		var errorDescription: String? {
			switch self {
			case .notSignedIn: "Sign in first."
			case .server(let message): message
			case .invalidResponse: "The server returned an unexpected response."
			}
		}
	}

	static func perform(baseURL: URL) async throws {
		let store = KeychainTokenStore()
		guard var tokens = try store.load() else { throw Failure.notSignedIn }
		let flow = OAuthFlow(baseURL: baseURL)
		if tokens.isStale() {
			tokens = try await refresh(using: flow, store: store, refreshToken: tokens.refreshToken)
		}
		var (data, response) = try await send(baseURL: baseURL, token: tokens.accessToken)
		if response.statusCode == 401 {
			let renewed = try await refresh(using: flow, store: store, refreshToken: tokens.refreshToken)
			(data, response) = try await send(baseURL: baseURL, token: renewed.accessToken)
		}
		guard (200..<300).contains(response.statusCode) else {
			let body = try? JSONDecoder().decode(ErrorBody.self, from: data)
			let message = body?.message ?? body?.error
				?? HTTPURLResponse.localizedString(forStatusCode: response.statusCode)
			throw Failure.server(message)
		}
		// The account is gone: drop the local credentials before the caller clears app state.
		try? store.clear()
	}

	private static func send(baseURL: URL, token: String) async throws -> (Data, HTTPURLResponse) {
		var request = URLRequest(url: baseURL.appending(path: "api/v1/me"))
		request.httpMethod = "DELETE"
		request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
		request.setValue("application/json", forHTTPHeaderField: "Accept")
		let (data, response) = try await URLSession.shared.data(for: request)
		guard let http = response as? HTTPURLResponse else { throw Failure.invalidResponse }
		return (data, http)
	}

	private static func refresh(
		using flow: OAuthFlow, store: KeychainTokenStore, refreshToken: String?
	) async throws -> TokenSet {
		guard let refreshToken else {
			try? store.clear()
			throw Failure.notSignedIn
		}
		let (data, response) = try await URLSession.shared.data(for: flow.refreshRequest(refreshToken: refreshToken))
		guard let http = response as? HTTPURLResponse else { throw Failure.invalidResponse }
		guard http.statusCode == 200 else {
			// A refused refresh token means this sign-in is over; a server error leaves it intact.
			if (400..<500).contains(http.statusCode) { try? store.clear() }
			let body = try? JSONDecoder().decode(ErrorBody.self, from: data)
			let message = body?.message ?? body?.error
				?? HTTPURLResponse.localizedString(forStatusCode: http.statusCode)
			throw Failure.server(message)
		}
		let renewed = try OAuthFlow.tokens(from: data)
		try store.save(renewed)
		return renewed
	}
}
