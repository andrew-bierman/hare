import Foundation

// MARK: - BYOK Provider Keys

/// Masked metadata for an org's BYOK provider key (`GET /api/v1/orgs/:orgId/provider-keys`).
public struct OrgProviderKey: Identifiable, Hashable, Codable, Sendable {
	public enum Status: String, Codable, Sendable {
		case active
		case revoked
	}

	public let id: String
	public let organizationId: String
	public let provider: String
	public let last4: String
	public let gatewayId: String?
	public let baseUrl: String?
	public let status: Status
	public let verifiedAt: String?
	public let rotatedAt: String?
	public let createdBy: String?
	public let createdAt: String
	public let updatedAt: String

	public init(
		id: String,
		organizationId: String,
		provider: String,
		last4: String,
		gatewayId: String? = nil,
		baseUrl: String? = nil,
		status: Status = .active,
		verifiedAt: String? = nil,
		rotatedAt: String? = nil,
		createdBy: String? = nil,
		createdAt: String = "2026-12-26T00:00:00.000Z",
		updatedAt: String = "2026-12-26T00:00:00.000Z"
	) {
		self.id = id
		self.organizationId = organizationId
		self.provider = provider
		self.last4 = last4
		self.gatewayId = gatewayId
		self.baseUrl = baseUrl
		self.status = status
		self.verifiedAt = verifiedAt
		self.rotatedAt = rotatedAt
		self.createdBy = createdBy
		self.createdAt = createdAt
		self.updatedAt = updatedAt
	}
}

/// Request body for adding, rotating, or checking a BYOK provider key.
public struct OrgProviderKeyInput: Encodable, Hashable, Sendable {
	public let apiKey: String?
	public let gatewayToken: String?
	public let gatewayId: String?
	public let baseUrl: String?

	public init(
		apiKey: String? = nil,
		gatewayToken: String? = nil,
		gatewayId: String? = nil,
		baseUrl: String? = nil
	) {
		self.apiKey = Self.trimmedOrNil(apiKey)
		self.gatewayToken = Self.trimmedOrNil(gatewayToken)
		self.gatewayId = Self.trimmedOrNil(gatewayId)
		self.baseUrl = Self.trimmedOrNil(baseUrl)
	}

	private static func trimmedOrNil(_ value: String?) -> String? {
		guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
			return nil
		}
		return trimmed
	}

	/// Redacts any secret values from an error message before showing it in the UI.
	public func redact(_ message: String) -> String {
		var result = message
		if let apiKey {
			result = result.replacingOccurrences(of: apiKey, with: "[redacted]")
		}
		if let gatewayToken {
			result = result.replacingOccurrences(of: gatewayToken, with: "[redacted]")
		}
		return result
	}
}

/// `POST /api/v1/orgs/:orgId/provider-keys/:provider/test` or `.../check`.
public struct TestOrgProviderKeyResult: Codable, Hashable, Sendable {
	public let ok: Bool
	public let reason: String?
	public let detail: String?

	public init(ok: Bool, reason: String? = nil, detail: String? = nil) {
		self.ok = ok
		self.reason = reason
		self.detail = detail
	}
}

/// `GET /api/v1/orgs/:orgId/provider-keys/:provider/models`.
public struct OrgProviderModelsResponse: Codable, Hashable, Sendable {
	public struct ProviderModel: Identifiable, Hashable, Codable, Sendable {
		public let id: String
		public let label: String

		public init(id: String, label: String) {
			self.id = id
			self.label = label
		}
	}

	public let models: [ProviderModel]
	public let detail: String?

	public init(models: [ProviderModel], detail: String? = nil) {
		self.models = models
		self.detail = detail
	}
}

/// `DELETE /api/v1/orgs/:orgId/provider-keys/:provider`.
public struct DeleteOrgProviderKeyResponse: Codable, Hashable, Sendable {
	public let provider: String
	public let deleted: Bool

	public init(provider: String, deleted: Bool) {
		self.provider = provider
		self.deleted = deleted
	}
}

// MARK: - AppModel People Helpers

public extension AppModel {
	/// Changes a member's org role (`PATCH /api/v1/orgs/:orgId/members/:memberId`), then reloads members.
	func changeMemberRole(memberID: String, role: OrgRole) async throws {
		guard let orgID = selectedOrgID else { throw SignInError.notSignedIn }
		_ = try await client.changeMemberRole(orgId: orgID, memberId: memberID, role: role)
		await loadMembers()
	}

	/// Removes a member from the selected org (`DELETE /api/v1/orgs/:orgId/members/:memberId`).
	func removeMember(memberID: String) async throws {
		guard let orgID = selectedOrgID else { throw SignInError.notSignedIn }
		_ = try await client.removeMember(orgId: orgID, memberId: memberID)
		await loadMembers()
	}

	/// Leaves the selected org, then reloads the remaining orgs.
	func leaveOrganization() async throws {
		guard let orgID = selectedOrgID else { throw SignInError.notSignedIn }
		_ = try await client.leaveOrganization(orgId: orgID)
		await loadOrgs()
	}

	/// Asks the server for the models the selected org's stored key for `provider` lists live.
	func providerModels(provider: String) async throws -> OrgProviderModelsResponse {
		guard let orgID = selectedOrgID else { throw SignInError.notSignedIn }
		return try await client.providerModels(orgId: orgID, provider: provider)
	}
}
