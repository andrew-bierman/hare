import Foundation

// MARK: - Members, Account, Usage, BYOK & Admin

extension APIClient {
	// MARK: - Members & Invites

	public func membersAndInvites(orgId: Org.ID) async throws -> MembersAndInvitesResponse {
		try await get(MembersAndInvitesResponse.self, "orgs/\(escape(orgId))/members")
	}

	public func createInviteLink(orgId: Org.ID) async throws -> CreatedInviteResponse {
		try await call(CreatedInviteResponse.self, "orgs/\(escape(orgId))/invites", method: "POST")
	}

	public func revokeInvite(orgId: Org.ID, invitationId: String) async throws -> RevokedInviteResponse {
		try await call(
			RevokedInviteResponse.self, "orgs/\(escape(orgId))/invites/\(escape(invitationId))", method: "DELETE")
	}

	/// `POST /api/v1/invites/:invitationId/accept`.
	public func acceptInvite(invitationId: String) async throws -> AcceptedInviteResponse {
		try await call(
			AcceptedInviteResponse.self, "invites/\(escape(invitationId))/accept", method: "POST")
	}

	// MARK: - Connected OAuth Apps

	/// `GET /api/v1/me/connected-apps`.
	public func connectedApps() async throws -> [ConnectedOAuthApp] {
		try await get(ConnectedOAuthAppsResponse.self, "me/connected-apps").apps
	}

	/// `DELETE /api/v1/me/connected-apps/:consentId`.
	public func revokeConnectedApp(consentId: String) async throws -> RevokedConnectedOAuthAppResponse {
		try await call(
			RevokedConnectedOAuthAppResponse.self, "me/connected-apps/\(escape(consentId))", method: "DELETE")
	}

	// MARK: - Linked Sign-In Methods

	/// `GET /api/v1/me/linked-accounts`.
	public func linkedAccounts() async throws -> [LinkedAccount] {
		try await get(LinkedAccountsResponse.self, "me/linked-accounts").accounts
	}

	/// `DELETE /api/v1/me/linked-accounts/:accountId`.
	public func unlinkAccount(accountId: String) async throws -> UnlinkedAccountResponse {
		try await call(
			UnlinkedAccountResponse.self, "me/linked-accounts/\(escape(accountId))", method: "DELETE")
	}

	/// `PATCH /api/v1/orgs/:orgId/members/:memberId` with `{role}`.
	public func changeMemberRole(
		orgId: Org.ID, memberId: String, role: OrgRole
	) async throws -> UpdatedMemberRoleResponse {
		try await call(
			UpdatedMemberRoleResponse.self,
			"orgs/\(escape(orgId))/members/\(escape(memberId))",
			method: "PATCH",
			body: try encoder.encode(ChangeMemberRoleBody(role: role)))
	}

	/// `DELETE /api/v1/orgs/:orgId/members/:memberId`.
	public func removeMember(orgId: Org.ID, memberId: String) async throws -> RemovedMemberResponse {
		do {
			return try await call(
				RemovedMemberResponse.self,
				"orgs/\(escape(orgId))/members/\(escape(memberId))",
				method: "DELETE")
		} catch APIError.server(let status, let code, let message)
			where code == "YOU_CANNOT_LEAVE_THE_ORGANIZATION_AS_THE_ONLY_OWNER"
				|| message == "YOU_CANNOT_LEAVE_THE_ORGANIZATION_AS_THE_ONLY_OWNER"
		{
			throw APIError.server(
				status: status, error: code, message: "Only another owner can remove an owner.")
		}
	}

	/// `POST /api/v1/orgs/:orgId/leave`.
	public func leaveOrganization(orgId: Org.ID) async throws -> LeaveOrganizationResponse {
		try await call(
			LeaveOrganizationResponse.self, "orgs/\(escape(orgId))/leave", method: "POST")
	}

	// MARK: - Usage & Ledger

	public func usageSummary(orgId: Org.ID, detectedTimezone: String? = nil) async throws -> UsageSummary {
		var path = "orgs/\(escape(orgId))/usage"
		if let detectedTimezone, !detectedTimezone.isEmpty,
			let encoded = detectedTimezone.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed)
		{
			path += "?detectedTimezone=\(encoded)"
		}
		return try await get(UsageSummary.self, path)
	}

	public func setOrgTimezone(orgId: Org.ID, timezone: String) async throws -> SetOrgTimezoneResponse {
		let body: JSONValue = ["timezone": .string(timezone)]
		return try await call(
			SetOrgTimezoneResponse.self, "orgs/\(escape(orgId))/usage/timezone", method: "PATCH",
			body: try encoder.encode(body))
	}

	public func dailySpend(orgId: Org.ID, days: Int = 30) async throws -> DailySpendResponse {
		try await get(DailySpendResponse.self, "orgs/\(escape(orgId))/usage/daily?days=\(days)")
	}

	public func ledgerEntries(orgId: Org.ID, page: Int = 0, pageSize: Int = 25) async throws -> LedgerEntriesResponse {
		try await get(LedgerEntriesResponse.self, "orgs/\(escape(orgId))/usage/ledger?page=\(page)&pageSize=\(pageSize)")
	}

	// MARK: - BYOK Provider Keys

	public func providerKeys(orgId: Org.ID) async throws -> [OrgProviderKey] {
		try await get([OrgProviderKey].self, "orgs/\(escape(orgId))/provider-keys")
	}

	public func addProviderKey(
		orgId: Org.ID, provider: String, input: OrgProviderKeyInput
	) async throws -> OrgProviderKey {
		try await call(
			OrgProviderKey.self, "orgs/\(escape(orgId))/provider-keys/\(escape(provider))", method: "PUT",
			body: try encoder.encode(input))
	}

	public func rotateProviderKey(
		orgId: Org.ID, provider: String, input: OrgProviderKeyInput
	) async throws -> OrgProviderKey {
		try await call(
			OrgProviderKey.self, "orgs/\(escape(orgId))/provider-keys/\(escape(provider))/rotate", method: "POST",
			body: try encoder.encode(input))
	}

	public func testProviderKey(orgId: Org.ID, provider: String) async throws -> TestOrgProviderKeyResult {
		try await call(
			TestOrgProviderKeyResult.self, "orgs/\(escape(orgId))/provider-keys/\(escape(provider))/test",
			method: "POST")
	}

	public func checkProviderConnection(
		orgId: Org.ID, provider: String, input: OrgProviderKeyInput
	) async throws -> TestOrgProviderKeyResult {
		try await call(
			TestOrgProviderKeyResult.self, "orgs/\(escape(orgId))/provider-keys/\(escape(provider))/check",
			method: "POST", body: try encoder.encode(input))
	}

	public func providerModels(orgId: Org.ID, provider: String) async throws -> OrgProviderModelsResponse {
		try await get(
			OrgProviderModelsResponse.self, "orgs/\(escape(orgId))/provider-keys/\(escape(provider))/models")
	}

	public func deleteProviderKey(orgId: Org.ID, provider: String) async throws -> DeleteOrgProviderKeyResponse {
		try await call(
			DeleteOrgProviderKeyResponse.self, "orgs/\(escape(orgId))/provider-keys/\(escape(provider))",
			method: "DELETE")
	}

	// MARK: - Platform Admin

	public func isPlatformAdmin() async throws -> Bool {
		try await get(IsPlatformAdminResponse.self, "admin/me").isPlatformAdmin
	}

	public func adminOrgs() async throws -> [AdminOrg] {
		try await get([AdminOrg].self, "admin/orgs")
	}

	public func adminReconcileRuns() async throws -> [AdminReconcileRun] {
		try await get([AdminReconcileRun].self, "admin/reconcile-runs")
	}

	public func grantOrgCredits(
		orgId: Org.ID, amountUsd: String, ref: String? = nil
	) async throws -> GrantCreditsResponse {
		var body: [String: JSONValue] = ["amountUsd": .string(amountUsd)]
		if let ref { body["ref"] = .string(ref) }
		return try await call(
			GrantCreditsResponse.self, "admin/orgs/\(escape(orgId))/grant", method: "POST",
			body: try encoder.encode(JSONValue.object(body)))
	}

	public func setOrgCaps(
		orgId: Org.ID, dailyCapUsd: String?, markupBps: Int
	) async throws -> SetOrgCapsResponse {
		let body: JSONValue = [
			"dailyCapUsd": dailyCapUsd.map(JSONValue.string) ?? .null,
			"markupBps": .number(Double(markupBps)),
		]
		return try await call(
			SetOrgCapsResponse.self, "admin/orgs/\(escape(orgId))/caps", method: "PATCH",
			body: try encoder.encode(body))
	}

	public func setOrgSuspended(orgId: Org.ID, suspended: Bool) async throws -> SetOrgSuspendedResponse {
		let body: JSONValue = ["suspended": .bool(suspended)]
		return try await call(
			SetOrgSuspendedResponse.self, "admin/orgs/\(escape(orgId))/status", method: "PATCH",
			body: try encoder.encode(body))
	}

	public func setOrgVoice(orgId: Org.ID, enabled: Bool) async throws -> SetOrgVoiceResponse {
		let body: JSONValue = ["enabled": .bool(enabled)]
		return try await call(
			SetOrgVoiceResponse.self, "admin/orgs/\(escape(orgId))/voice", method: "PATCH",
			body: try encoder.encode(body))
}
}
