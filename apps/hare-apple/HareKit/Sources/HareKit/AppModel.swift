import Foundation
import Observation

/// App state behind the split view: sign-in, orgs, the selected org's agents, and the selected agent.
@MainActor
@Observable
public final class AppModel {
	public private(set) var isSignedIn = false
	public private(set) var isSigningIn = false
	public private(set) var orgs: [Org] = []
	/// The signed-in user, for the Account screen; nil until loaded.
	public private(set) var user: Me.User?
	public private(set) var agents: [Agent] = []
	public var selectedOrgID: Org.ID?
	public var selectedAgentID: Agent.ID?
	public var errorMessage: String?

	private let client: any HareClient
	/// Bumped on sign-out, so a load that started before it drops its result.
	private var session = 0

	public init(client: any HareClient, webURL: URL = URL(string: "https://hare.biermancollective.com")!) {
		self.client = client
		self.webURL = webURL
	}

	public var selectedAgent: Agent? {
		agents.first { $0.id == selectedAgentID }
	}

	public var selectedOrg: Org? {
		orgs.first { $0.id == selectedOrgID }
	}

	/// The web app, for what `/api/v1` doesn't serve yet (members, usage).
	public let webURL: URL

	/// Pull to refresh: orgs, then the selected org's agents.
	public func refresh() async {
		await loadOrgs()
		await loadUser()
	}

	public func loadUser() async {
		let session = session
		do {
			let user = try await client.currentUser()
			guard isSignedIn, session == self.session else { return }
			self.user = user
		} catch {
			handle(error, session: session)
		}
	}

	/// A chat session with an agent in the selected org; it opens its socket when run.
	public func chatSession(for agent: Agent) -> ChatSession? {
		guard let orgID = selectedOrgID else { return nil }
		let client = client
		return ChatSession(agentID: agent.id) {
			try await client.openChat(orgId: orgID, agentId: agent.id)
		}
	}

	/// A voice call with an agent in the selected org; it opens its socket when called.
	public func voiceSession(for agent: Agent) -> VoiceSession? {
		guard let orgID = selectedOrgID else { return nil }
		let client = client
		return VoiceSession {
			try await client.openVoice(orgId: orgID, agentId: agent.id)
		}
	}

	public func agentSettings(for agent: Agent) -> SpecSettingsModel? {
		guard let orgID = selectedOrgID else { return nil }
		return SpecSettingsModel(client: client, orgID: orgID, agentID: agent.id)
	}

	/// Reports a message in the chat with `conversationId` for moderation review.
	public func reportMessage(
		conversationId: Agent.ID, messageId: String, reason: String = "other", details: String? = nil
	) async throws {
		_ = try await client.reportMessage(
			conversationId: conversationId, messageId: messageId, reason: reason, details: details)
	}

	/// On launch: resume a sign-in stored in the Keychain.
	public func restore() async {
		guard !isSignedIn, await client.hasSession() else { return }
		isSignedIn = true
		await loadOrgs()
		await loadUser()
	}

	/// GitHub sign-in through hare-web (`ASWebAuthenticationSession` via `authenticate`).
	public func signIn(using authenticate: @escaping WebAuthenticate) async {
		await runSignIn { try await client.signIn(using: authenticate) }
	}

	/// Native Sign in with Apple: the system sheet returns an identity token that hare-web verifies
	/// and exchanges for the app's bearer tokens.
	public func signInWithApple(_ credential: AppleSignInCredential) async {
		await runSignIn { try await client.signInWithApple(credential) }
	}

	/// A failure from the system Apple sheet before there is a credential to exchange.
	public func signInWithAppleFailed(_ error: any Error) {
		guard !Self.isCancellation(error) else { return }
		errorMessage = error.localizedDescription
	}

	private func runSignIn(_ operation: () async throws -> Void) async {
		isSigningIn = true
		defer { isSigningIn = false }
		do {
			try await operation()
		} catch {
			if !Self.isCancellation(error) { errorMessage = error.localizedDescription }
			return
		}
		errorMessage = nil
		isSignedIn = true
		await loadOrgs()
		await loadUser()
	}

	public func signOut() async {
		clear()
		await client.signOut()
	}

	/// Deletes the account on the server, then clears local state and stored credentials on success.
	/// Throws when the server refuses, keeping the session signed in, for the Account screen to show in place.
	/// An expired sign-in goes back to the sign-in screen, which says the account was not deleted.
	public func deleteAccount() async throws {
		do {
			try await client.deleteAccount()
		} catch {
			if error as? SignInError == .notSignedIn {
				clear()
				errorMessage = "Your account was not deleted because your sign-in expired. Sign in and try again."
			}
			throw error
		}
		errorMessage = nil
		clear()
		await client.signOut()
	}

	public func loadOrgs() async {
		let session = session
		do {
			let orgs = try await client.orgs()
			guard isSignedIn, session == self.session else { return }
			self.orgs = orgs
			if selectedOrgID == nil || !orgs.contains(where: { $0.id == selectedOrgID }) {
				selectedOrgID = orgs.first?.id
			}
			await loadAgents()
		} catch {
			handle(error, session: session)
		}
	}

	public func loadAgents() async {
		guard let orgID = selectedOrgID else {
			agents = []
			selectedAgentID = nil
			return
		}
		let session = session
		do {
			let agents = try await client.agents(orgId: orgID)
			// A slower response for an org that is no longer selected, or from before sign-out, is stale.
			guard isSignedIn, session == self.session, selectedOrgID == orgID else { return }
			self.agents = agents
			if !agents.contains(where: { $0.id == selectedAgentID }) { selectedAgentID = nil }
		} catch {
			handle(error, session: session)
		}
	}

	private func clear() {
		session += 1
		isSignedIn = false
		orgs = []
		user = nil
		agents = []
		selectedOrgID = nil
		selectedAgentID = nil
	}

	private func handle(_ error: any Error, session: Int) {
		guard session == self.session, !Self.isCancellation(error) else { return }
		// The stored sign-in is gone or was refused: back to the sign-in screen.
		if error as? SignInError == .notSignedIn {
			clear()
			return
		}
		errorMessage = error.localizedDescription
	}

	private static func isCancellation(_ error: any Error) -> Bool {
		if error is CancellationError { return true }
		if (error as? URLError)?.code == .cancelled { return true }
		let ns = error as NSError
		// ASWebAuthenticationSessionError.canceledLogin / ASAuthorizationError.canceled
		return (ns.domain == "com.apple.AuthenticationServices.WebAuthenticationSession" && ns.code == 1)
			|| (ns.domain == "com.apple.AuthenticationServices.AuthorizationError" && ns.code == 1001)
	}
}
