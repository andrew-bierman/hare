import Foundation

// MARK: - Members, Usage, Admin & BYOK Provider Keys

extension AppModel {
	// MARK: - Members & Invites

	public func loadMembers() async {
		guard isSignedIn, let orgID = selectedOrgID else { return }
		let session = session
		do {
			let data = try await client.membersAndInvites(orgId: orgID)
			guard isSignedIn, session == self.session, selectedOrgID == orgID else { return }
			loadedMembers = Loaded(orgID: orgID, value: data)
			failedMembers = nil
		} catch {
			guard session == self.session, !Self.isCancellation(error) else { return }
			if error as? SignInError == .notSignedIn {
				clear()
				return
			}
			guard selectedOrgID == orgID else { return }
			failedMembers = Loaded(orgID: orgID, value: error.localizedDescription)
		}
	}

	public func createInviteLink() async throws -> CreatedInviteResponse {
		guard let orgID = selectedOrgID else { throw SignInError.notSignedIn }
		let created = try await performAuthenticated { try await client.createInviteLink(orgId: orgID) }
		await loadMembers()
		return created
	}

	public func revokeInvite(id: String) async throws {
		guard let orgID = selectedOrgID else { throw SignInError.notSignedIn }
		_ = try await performAuthenticated { try await client.revokeInvite(orgId: orgID, invitationId: id) }
		await loadMembers()
	}

	// MARK: - Usage & Ledger

	public func loadUsage(page: Int = 0, pageSize: Int = 25) async {
		guard isSignedIn, let orgID = selectedOrgID else { return }
		let session = session
		let detectedTimezone = TimeZone.current.identifier
		do {
			async let summaryTask = client.usageSummary(orgId: orgID, detectedTimezone: detectedTimezone)
			async let dailyTask = client.dailySpend(orgId: orgID, days: 14)
			async let ledgerTask = client.ledgerEntries(orgId: orgID, page: page, pageSize: pageSize)
			let (summary, daily, ledger) = try await (summaryTask, dailyTask, ledgerTask)
			guard isSignedIn, session == self.session, selectedOrgID == orgID else { return }
			loadedUsageSummary = Loaded(orgID: orgID, value: summary)
			loadedDailySpend = Loaded(orgID: orgID, value: daily)
			loadedLedger = Loaded(orgID: orgID, value: ledger)
			failedUsage = nil
		} catch {
			guard session == self.session, !Self.isCancellation(error) else { return }
			if error as? SignInError == .notSignedIn {
				clear()
				return
			}
			guard selectedOrgID == orgID else { return }
			failedUsage = Loaded(orgID: orgID, value: error.localizedDescription)
		}
	}

	public func checkPlatformAdmin() async {
		guard isSignedIn, !isDemoMode else {
			isPlatformAdmin = false
			return
		}
		let session = session
		let result = (try? await client.isPlatformAdmin()) ?? false
		guard isSignedIn, session == self.session else { return }
		isPlatformAdmin = result
	}

	public func setOrgTimezone(_ timezone: String) async throws {
		guard let orgID = selectedOrgID else { throw SignInError.notSignedIn }
		_ = try await performAuthenticated { try await client.setOrgTimezone(orgId: orgID, timezone: timezone) }
		await loadUsage()
	}

	// MARK: - BYOK Provider Keys

	public func loadProviderKeys() async {
		guard isSignedIn, let orgID = selectedOrgID else { return }
		let session = session
		do {
			let keys = try await client.providerKeys(orgId: orgID)
			guard isSignedIn, session == self.session, selectedOrgID == orgID else { return }
			loadedProviderKeys = Loaded(orgID: orgID, value: keys)
			failedProviderKeys = nil
		} catch {
			guard session == self.session, !Self.isCancellation(error) else { return }
			if error as? SignInError == .notSignedIn {
				clear()
				return
			}
			guard selectedOrgID == orgID else { return }
			failedProviderKeys = Loaded(orgID: orgID, value: error.localizedDescription)
		}
	}

	public func addProviderKey(provider: String, input: OrgProviderKeyInput) async throws -> OrgProviderKey {
		guard let orgID = selectedOrgID else { throw SignInError.notSignedIn }
		let saved = try await performAuthenticated {
			try await client.addProviderKey(orgId: orgID, provider: provider, input: input)
		}
		await loadProviderKeys()
		return saved
	}

	public func rotateProviderKey(provider: String, input: OrgProviderKeyInput) async throws -> OrgProviderKey {
		guard let orgID = selectedOrgID else { throw SignInError.notSignedIn }
		let updated = try await performAuthenticated {
			try await client.rotateProviderKey(orgId: orgID, provider: provider, input: input)
		}
		await loadProviderKeys()
		return updated
	}

	public func testProviderKey(provider: String) async throws -> TestOrgProviderKeyResult {
		guard let orgID = selectedOrgID else { throw SignInError.notSignedIn }
		let result = try await performAuthenticated {
			try await client.testProviderKey(orgId: orgID, provider: provider)
		}
		await loadProviderKeys()
		return result
	}

	public func checkProviderConnection(provider: String, input: OrgProviderKeyInput) async throws -> TestOrgProviderKeyResult {
		guard let orgID = selectedOrgID else { throw SignInError.notSignedIn }
		return try await performAuthenticated {
			try await client.checkProviderConnection(orgId: orgID, provider: provider, input: input)
		}
	}

	public func deleteProviderKey(provider: String) async throws {
		guard let orgID = selectedOrgID else { throw SignInError.notSignedIn }
		_ = try await performAuthenticated {
			try await client.deleteProviderKey(orgId: orgID, provider: provider)
		}
		await loadProviderKeys()
	}
}
