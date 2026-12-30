import Foundation

extension StubHareClient {
	// MARK: - Members & Invitations

	public func membersAndInvites(orgId: Org.ID) async throws -> MembersAndInvitesResponse {
		let role = Self.sampleOrgs.first { $0.id == orgId }?.role ?? .member
		if membersByOrg[orgId] == nil {
			membersByOrg[orgId] = [
				OrgMember(id: "mem_ada", userId: "user_stub", role: role, name: "Ada Lovelace", email: "ada@example.com"),
				OrgMember(id: "mem_grace", userId: "user_grace", role: .admin, name: "Grace Hopper", email: "grace@example.com"),
			]
		}
		let members = membersByOrg[orgId] ?? []
		let invitations = role == .member ? [] : (invitesByOrg[orgId] ?? [])
		return MembersAndInvitesResponse(
			role: role, organizationId: orgId, members: members, invitations: invitations)
	}

	public func changeMemberRole(
		orgId: Org.ID, memberId: String, role: OrgRole
	) async throws -> UpdatedMemberRoleResponse {
		_ = try await membersAndInvites(orgId: orgId)
		guard var members = membersByOrg[orgId],
			let index = members.firstIndex(where: { $0.id == memberId })
		else {
			throw APIError.server(status: 404, error: "NOT_FOUND", message: "Member not found.")
		}
		let current = members[index]
		members[index] = OrgMember(
			id: current.id, userId: current.userId, role: role, name: current.name,
			email: current.email, image: current.image)
		membersByOrg[orgId] = members
		return UpdatedMemberRoleResponse(id: memberId, role: role)
	}

	public func removeMember(orgId: Org.ID, memberId: String) async throws -> RemovedMemberResponse {
		_ = try await membersAndInvites(orgId: orgId)
		guard var members = membersByOrg[orgId],
			let index = members.firstIndex(where: { $0.id == memberId })
		else {
			throw APIError.server(status: 404, error: "NOT_FOUND", message: "Member not found.")
		}
		members.remove(at: index)
		membersByOrg[orgId] = members
		return RemovedMemberResponse(id: memberId)
	}

	public func leaveOrganization(orgId: Org.ID) async throws -> LeaveOrganizationResponse {
		leftOrgs.insert(orgId)
		membersByOrg[orgId] = nil
		return LeaveOrganizationResponse(organizationId: orgId)
	}

	public func createInviteLink(orgId: Org.ID) async throws -> CreatedInviteResponse {
		let role = Self.sampleOrgs.first { $0.id == orgId }?.role ?? .member
		guard role != .member else {
			throw APIError.server(status: 403, error: "FORBIDDEN", message: "Only owners and admins can create invites.")
		}
		let id = "inv_\(UUID().uuidString.prefix(8))"
		let expiresAt = "2027-01-02T00:00:00.000Z"
		invitesByOrg[orgId, default: []].append(OrgInvitation(id: id, role: .member, expiresAt: expiresAt))
		return CreatedInviteResponse(id: id, organizationId: orgId, role: .member, status: "pending", expiresAt: expiresAt)
	}

	public func revokeInvite(orgId: Org.ID, invitationId: String) async throws -> RevokedInviteResponse {
		invitesByOrg[orgId]?.removeAll { $0.id == invitationId }
		return RevokedInviteResponse(id: invitationId, status: "canceled")
	}

	public func acceptInvite(invitationId: String) async throws -> AcceptedInviteResponse {
		let trimmed = invitationId.trimmingCharacters(in: .whitespacesAndNewlines)
		if trimmed == "expired" {
			throw APIError.server(status: 400, error: "BAD_REQUEST", message: "This invitation has expired.")
		}
		if trimmed == "revoked" {
			throw APIError.server(status: 400, error: "BAD_REQUEST", message: "This invitation has been revoked.")
		}
		let orgId = "org_invited_\(trimmed)"
		if !joinedOrgs.contains(where: { $0.id == orgId }),
			!Self.sampleOrgs.contains(where: { $0.id == orgId })
		{
			joinedOrgs.append(Org(id: orgId, name: "Invited Workspace", slug: "invited-\(trimmed)", role: .member))
		}
		leftOrgs.remove(orgId)
		return AcceptedInviteResponse(organizationId: orgId, role: .member)
	}

	// MARK: - Usage & Billing

	public func usageSummary(orgId: Org.ID, detectedTimezone: String?) async throws -> UsageSummary {
		let role = Self.sampleOrgs.first { $0.id == orgId }?.role ?? .member
		let tz = timezoneByOrg[orgId] ?? detectedTimezone ?? "UTC"
		let isPersonal = orgId == "org_personal"
		return UsageSummary(
			organizationId: orgId,
			mode: .hosted,
			balanceMicroUsd: isPersonal ? 12_450_000 : 4_200_000,
			dailyCapMicroUsd: isPersonal ? 5_000_000 : nil,
			markupBps: 10_000,
			voiceEnabled: true,
			status: .active,
			timezone: tz,
			canManageTimezone: role != .member,
			todayStartMs: 1_766_707_200_000,
			todayOrgSpendMicroUsd: isPersonal ? 185_000 : 0,
			todayByAgent: isPersonal
				? [
					.init(agentId: "agent_assistant", agentName: "Assistant", spendMicroUsd: 140_000),
					.init(agentId: "agent_notes", agentName: "Notes", spendMicroUsd: 45_000),
				]
				: []
		)
	}

	public func setOrgTimezone(orgId: Org.ID, timezone: String) async throws -> SetOrgTimezoneResponse {
		timezoneByOrg[orgId] = timezone
		return SetOrgTimezoneResponse(timezone: timezone)
	}

	public func dailySpend(orgId: Org.ID, days: Int) async throws -> DailySpendResponse {
		let tz = timezoneByOrg[orgId] ?? "UTC"
		let isPersonal = orgId == "org_personal"
		return DailySpendResponse(
			timeZone: tz,
			days: [
				.init(date: "2026-12-24", spendMicroUsd: isPersonal ? 320_000 : 0),
				.init(date: "2026-12-25", spendMicroUsd: isPersonal ? 210_000 : 0),
				.init(date: "2026-12-26", spendMicroUsd: isPersonal ? 185_000 : 0),
			],
			turnsToday: isPersonal ? 12 : 0
		)
	}

	public func ledgerEntries(orgId: Org.ID, page: Int, pageSize: Int) async throws -> LedgerEntriesResponse {
		let isPersonal = orgId == "org_personal"
		let items: [LedgerEntry] = isPersonal
			? [
				LedgerEntry(
					id: "led_1", kind: .charge, microUsd: -140_000, baseMicroUsd: 140_000,
					ref: "turn:1", agentId: "agent_assistant", agentName: "Assistant",
					meter: "chat", model: "@cf/moonshotai/kimi-k2.6", credential: "credits",
					at: 1_766_750_000_000),
				LedgerEntry(
					id: "led_2", kind: .grant, microUsd: 10_000_000, baseMicroUsd: nil,
					ref: "grant:welcome", at: 1_766_600_000_000),
			]
			: []
		return LedgerEntriesResponse(items: items, total: items.count, page: page, pageSize: pageSize)
	}

	// MARK: - BYOK Provider Keys

	public func providerKeys(orgId: Org.ID) async throws -> [OrgProviderKey] {
		keysByOrg[orgId] ?? []
	}

	public func addProviderKey(
		orgId: Org.ID, provider: String, input: OrgProviderKeyInput
	) async throws -> OrgProviderKey {
		let secret = input.apiKey ?? input.gatewayToken ?? "0000"
		let last4 = String(secret.suffix(4))
		let key = OrgProviderKey(
			id: "key_\(provider)", organizationId: orgId, provider: provider, last4: last4,
			gatewayId: input.gatewayId, baseUrl: input.baseUrl, status: .active)
		var list = keysByOrg[orgId] ?? []
		list.removeAll { $0.provider == provider }
		list.append(key)
		keysByOrg[orgId] = list
		return key
	}

	public func rotateProviderKey(
		orgId: Org.ID, provider: String, input: OrgProviderKeyInput
	) async throws -> OrgProviderKey {
		let secret = input.apiKey ?? input.gatewayToken ?? "0000"
		let last4 = String(secret.suffix(4))
		var list = keysByOrg[orgId] ?? []
		let existing = list.first { $0.provider == provider }
		let updated = OrgProviderKey(
			id: existing?.id ?? "key_\(provider)", organizationId: orgId, provider: provider, last4: last4,
			gatewayId: input.gatewayId ?? existing?.gatewayId, baseUrl: input.baseUrl ?? existing?.baseUrl,
			status: .active, rotatedAt: "2026-12-26T12:00:00.000Z")
		list.removeAll { $0.provider == provider }
		list.append(updated)
		keysByOrg[orgId] = list
		return updated
	}

	public func testProviderKey(orgId: Org.ID, provider: String) async throws -> TestOrgProviderKeyResult {
		TestOrgProviderKeyResult(ok: true)
	}

	public func checkProviderConnection(
		orgId: Org.ID, provider: String, input: OrgProviderKeyInput
	) async throws -> TestOrgProviderKeyResult {
		TestOrgProviderKeyResult(ok: true)
	}

	public func providerModels(orgId: Org.ID, provider: String) async throws -> OrgProviderModelsResponse {
		OrgProviderModelsResponse(models: [.init(id: "\(provider)/default", label: "Default")])
	}

	public func deleteProviderKey(orgId: Org.ID, provider: String) async throws -> DeleteOrgProviderKeyResponse {
		let before = keysByOrg[orgId]?.count ?? 0
		keysByOrg[orgId]?.removeAll { $0.provider == provider }
		let after = keysByOrg[orgId]?.count ?? 0
		return DeleteOrgProviderKeyResponse(provider: provider, deleted: after < before)
	}
}
