import Foundation

// MARK: - Auth, Account, Connected Apps & Invites

extension AppModel {
	/// Loads sign-in methods linked to the signed-in user (`GET /api/v1/me/linked-accounts`).
	public func loadLinkedAccounts() async {
		guard isSignedIn else { return }
		let session = session
		linkedAccountsError = nil
		do {
			let accounts = try await client.linkedAccounts()
			guard isSignedIn, session == self.session else { return }
			linkedAccounts = accounts
			hasLoadedLinkedAccounts = true
			linkedAccountsError = nil
		} catch {
			guard isSignedIn, session == self.session, !Self.isCancellation(error) else { return }
			if error as? SignInError == .notSignedIn {
				clear()
				return
			}
			linkedAccountsError = error.localizedDescription
		}
	}

	/// Unlinks a sign-in method from the signed-in user (`DELETE /api/v1/me/linked-accounts/:accountId`).
	public func unlinkAccount(accountId: String) async throws {
		let session = session
		do {
			_ = try await client.unlinkAccount(accountId: accountId)
			guard isSignedIn, session == self.session else { return }
			linkedAccounts.removeAll { $0.id == accountId }
			hasLoadedLinkedAccounts = true
		} catch {
			if error as? SignInError == .notSignedIn {
				clear()
			}
			throw error
		}
	}

	/// Invite URL for an invitation id on the configured web origin.
	public func inviteURL(for invitationId: String) -> URL {
		webURL.appending(path: "invite").appending(path: invitationId)
	}

	/// Handles an incoming custom-scheme or universal link, queuing invite links for confirmation.
	@discardableResult
	public func handleIncomingURL(_ url: URL) -> Bool {
		guard let invitationId = InviteDeepLink.invitationID(from: url) else { return false }
		pendingInviteID = invitationId
		return true
	}

	/// Loads OAuth applications authorized for the signed-in user (`GET /api/v1/me/connected-apps`).
	public func loadConnectedApps() async {
		guard isSignedIn else { return }
		let session = session
		connectedAppsError = nil
		do {
			let apps = try await client.connectedApps()
			guard isSignedIn, session == self.session else { return }
			connectedApps = apps
			hasLoadedConnectedApps = true
			connectedAppsError = nil
		} catch {
			guard isSignedIn, session == self.session, !Self.isCancellation(error) else { return }
			if error as? SignInError == .notSignedIn {
				clear()
				return
			}
			connectedAppsError = error.localizedDescription
		}
	}

	/// Revokes a connected OAuth application (`DELETE /api/v1/me/connected-apps/:consentId`).
	public func revokeConnectedApp(consentId: String) async throws {
		let session = session
		do {
			_ = try await client.revokeConnectedApp(consentId: consentId)
			guard isSignedIn, session == self.session else { return }
			connectedApps.removeAll { $0.consentId == consentId }
			hasLoadedConnectedApps = true
		} catch {
			if error as? SignInError == .notSignedIn {
				clear()
			}
			throw error
		}
	}

	/// Accepts an organization invite link (`POST /api/v1/invites/:invitationId/accept`), refreshes orgs,
	/// and switches to the joined organization.
	@discardableResult
	public func acceptInvite(invitationId: String) async throws -> AcceptedInviteResponse {
		let session = session
		do {
			let accepted = try await client.acceptInvite(invitationId: invitationId)
			guard isSignedIn, session == self.session else { return accepted }
			if pendingInviteID == invitationId {
				pendingInviteID = nil
			}
			await loadOrgs()
			if orgs.contains(where: { $0.id == accepted.organizationId }) {
				selectedOrgID = accepted.organizationId
			}
			return accepted
		} catch {
			if error as? SignInError == .notSignedIn {
				clear()
			}
			throw error
		}
	}

	public func loadUser() async {
		let session = session
		do {
			let user = try await client.currentUser()
			guard isSignedIn, session == self.session else { return }
			if let user {
				if let cachedUser = cache.load(Me.User.self, for: .user), cachedUser.id != user.id {
					cache.clearAll()
					if !orgs.isEmpty { cache.save(orgs, for: .orgs) }
					if let selectedOrgID {
						cache.save(selectedOrgID, for: .selectedOrgID)
						if !agents.isEmpty { cache.save(agents, for: .agents(orgID: selectedOrgID)) }
					}
				}
				cache.save(user, for: .user)
			} else {
				cache.remove(for: .user)
			}
			self.user = user
		} catch {
			handle(error, session: session)
		}
	}

	/// On launch: resume a sign-in stored in the Keychain, hydrating cached data immediately.
	public func restore() async {
		await registerSessionInvalidationHandler()
		guard !isSignedIn, await client.hasSession() else { return }
		isSignedIn = true
		hydrateLaunchFromCache()
		async let orgsTask: Void = loadOrgs()
		async let userTask: Void = loadUser()
		async let activityTask: Void = loadActivity()
		_ = await (orgsTask, userTask, activityTask)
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
		await registerSessionInvalidationHandler()
		errorMessage = nil
		isSigningIn = true
		defer { isSigningIn = false }
		do {
			try await operation()
		} catch {
			if !Self.isCancellation(error) { errorMessage = error.localizedDescription }
			return
		}
		errorMessage = nil
		deletionNotice = nil
		isSignedIn = true
		async let orgsTask: Void = loadOrgs()
		async let userTask: Void = loadUser()
		_ = await (orgsTask, userTask)
	}

	/// Switches to an interactive local demo using `StubHareClient` without touching Keychain or credentials.
	public func enterDemoMode() async {
		clear(wipeCache: false)
		errorMessage = nil
		client = StubHareClient(
			signedIn: true,
			mcpServers: StubHareClient.sampleMcpServers,
			activity: .sample,
			thread: StubHareClient.sampleThread
		)
		isDemoMode = true
		isSignedIn = true
		async let orgsTask: Void = loadOrgs()
		async let userTask: Void = loadUser()
		_ = await (orgsTask, userTask)
		async let activityTask: Void = loadActivity()
		async let usageTask: Void = loadUsage()
		_ = await (activityTask, usageTask)
	}

	/// Exits demo mode, clears sample state, and restores the live `HareClient` without touching stored credentials.
	public func exitDemoMode() {
		clear(wipeCache: false)
		errorMessage = nil
		isDemoMode = false
		client = liveClient
	}

	public func signOut() async {
		if isDemoMode {
			exitDemoMode()
			return
		}
		errorMessage = nil
		clear()
		await client.signOut()
	}

	static let deletionUnansweredMessage =
		"Your account may already be deleted: Hare got no answer to your request. Signing in again shows your account if it is still there, and starts a new one if it is not. If it is deleted and Apple still lists Hare, open Settings, tap your name, then Sign in with Apple, select Hare and tap Delete."

	/// The server's own words when it answered that the account is closed and being deleted, else nil.
	public static func closingAccountMessage(_ error: any Error) -> String? {
		guard case .server(409, _, let message) = error as? APIError else { return nil }
		return message
	}

	/// False for a refusal: then the account was not deleted.
	private static func leftUnanswered(_ error: any Error) -> Bool {
		guard case .server(let status, _, _) = error as? APIError else { return true }
		return status >= 500
	}

	/// Deletes the account on the server, then clears local state and stored credentials on success.
	/// Throws when the server refuses, keeping the session signed in, for the Account screen to show in place.
	/// An expired sign-in goes back to the sign-in screen, which says the account was not deleted, unless an
	/// earlier request got no answer: then the server may have deleted it, which also ends the sign-in.
	public func deleteAccount() async throws {
		let appleAccessRemains: Bool
		do {
			appleAccessRemains = try await client.deleteAccount()
		} catch {
			if error as? SignInError == .notSignedIn {
				clear()
				errorMessage = deletionNotice
					?? "Your account was not deleted because your sign-in expired. Sign in and try again."
			} else if let closing = Self.closingAccountMessage(error) {
				deletionNotice = closing
			} else if Self.leftUnanswered(error) {
				deletionNotice = Self.deletionUnansweredMessage
			}
			throw error
		}
		clear()
		errorMessage = appleAccessRemains
			? "Your account is deleted, but Apple still lists Hare. To remove it, open Settings, tap your name, then Sign in with Apple, select Hare and tap Delete."
			: nil
		await client.signOut()
	}
}
