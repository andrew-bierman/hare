import Foundation

// MARK: - Members & Invitations

/// A member of an organization (`GET /api/v1/orgs/:orgId/members`).
public struct OrgMember: Identifiable, Hashable, Codable, Sendable {
	public let id: String
	public let userId: String
	public let role: OrgRole
	public let name: String
	public let email: String
	public let image: String?

	public init(id: String, userId: String, role: OrgRole, name: String, email: String, image: String? = nil) {
		self.id = id
		self.userId = userId
		self.role = role
		self.name = name
		self.email = email
		self.image = image
	}
}

/// A pending invitation link for an organization.
public struct OrgInvitation: Identifiable, Hashable, Codable, Sendable {
	public let id: String
	public let role: OrgRole
	public let expiresAt: String

	public init(id: String, role: OrgRole, expiresAt: String) {
		self.id = id
		self.role = role
		self.expiresAt = expiresAt
	}
}

/// `GET /api/v1/orgs/:orgId/members`.
public struct MembersAndInvitesResponse: Codable, Hashable, Sendable {
	public let role: OrgRole
	public let organizationId: String
	public let members: [OrgMember]
	public let invitations: [OrgInvitation]

	public init(
		role: OrgRole,
		organizationId: String,
		members: [OrgMember],
		invitations: [OrgInvitation]
	) {
		self.role = role
		self.organizationId = organizationId
		self.members = members
		self.invitations = invitations
	}
}

/// `POST /api/v1/orgs/:orgId/invites`.
public struct CreatedInviteResponse: Codable, Hashable, Sendable {
	public let id: String
	public let organizationId: String
	public let role: OrgRole
	public let status: String
	public let expiresAt: String

	public init(id: String, organizationId: String, role: OrgRole, status: String, expiresAt: String) {
		self.id = id
		self.organizationId = organizationId
		self.role = role
		self.status = status
		self.expiresAt = expiresAt
	}
}

/// `DELETE /api/v1/orgs/:orgId/invites/:invitationId`.
public struct RevokedInviteResponse: Codable, Hashable, Sendable {
	public let id: String
	public let status: String

	public init(id: String, status: String) {
		self.id = id
		self.status = status
	}
}

// MARK: - Usage, Daily Spend & Ledger

/// `GET /api/v1/orgs/:orgId/usage`.
public struct UsageSummary: Codable, Hashable, Sendable {
	public enum Mode: String, Codable, Sendable {
		case hosted
		case selfHosted = "self"
	}

	public enum Status: String, Codable, Sendable {
		case active
		case suspended
	}

	public struct AgentSpend: Identifiable, Hashable, Codable, Sendable {
		public var id: String { agentId }
		public let agentId: String
		public let agentName: String
		public let spendMicroUsd: Int

		public init(agentId: String, agentName: String, spendMicroUsd: Int) {
			self.agentId = agentId
			self.agentName = agentName
			self.spendMicroUsd = spendMicroUsd
		}
	}

	public let organizationId: String
	public let mode: Mode
	public let balanceMicroUsd: Int
	public let dailyCapMicroUsd: Int?
	public let markupBps: Int
	public let voiceEnabled: Bool
	public let status: Status
	public let timezone: String
	public let canManageTimezone: Bool
	public let todayStartMs: Int64
	public let todayOrgSpendMicroUsd: Int
	public let todayByAgent: [AgentSpend]

	public init(
		organizationId: String,
		mode: Mode = .hosted,
		balanceMicroUsd: Int,
		dailyCapMicroUsd: Int? = nil,
		markupBps: Int = 10_000,
		voiceEnabled: Bool = true,
		status: Status = .active,
		timezone: String = "UTC",
		canManageTimezone: Bool = true,
		todayStartMs: Int64 = 0,
		todayOrgSpendMicroUsd: Int = 0,
		todayByAgent: [AgentSpend] = []
	) {
		self.organizationId = organizationId
		self.mode = mode
		self.balanceMicroUsd = balanceMicroUsd
		self.dailyCapMicroUsd = dailyCapMicroUsd
		self.markupBps = markupBps
		self.voiceEnabled = voiceEnabled
		self.status = status
		self.timezone = timezone
		self.canManageTimezone = canManageTimezone
		self.todayStartMs = todayStartMs
		self.todayOrgSpendMicroUsd = todayOrgSpendMicroUsd
		self.todayByAgent = todayByAgent
	}
}

/// `PATCH /api/v1/orgs/:orgId/usage/timezone`.
public struct SetOrgTimezoneResponse: Codable, Hashable, Sendable {
	public let timezone: String

	public init(timezone: String) {
		self.timezone = timezone
	}
}

/// `GET /api/v1/orgs/:orgId/usage/daily`.
public struct DailySpendResponse: Codable, Hashable, Sendable {
	public struct DaySpend: Identifiable, Hashable, Codable, Sendable {
		public var id: String { date }
		public let date: String
		public let spendMicroUsd: Int

		public init(date: String, spendMicroUsd: Int) {
			self.date = date
			self.spendMicroUsd = spendMicroUsd
		}
	}

	public let timeZone: String
	public let days: [DaySpend]
	public let turnsToday: Int
	public let lastActivityByAgent: [String: Int64]

	public init(
		timeZone: String,
		days: [DaySpend],
		turnsToday: Int,
		lastActivityByAgent: [String: Int64] = [:]
	) {
		self.timeZone = timeZone
		self.days = days
		self.turnsToday = turnsToday
		self.lastActivityByAgent = lastActivityByAgent
	}
}

/// A single entry in an org's billing ledger (`GET /api/v1/orgs/:orgId/usage/ledger`).
public struct LedgerEntry: Identifiable, Hashable, Codable, Sendable {
	public enum Kind: String, Codable, Sendable {
		case grant
		case charge
		case adjust
	}

	public let id: String
	public let kind: Kind
	public let microUsd: Int
	public let baseMicroUsd: Int?
	public let ref: String
	public let agentId: String?
	public let agentName: String?
	public let turnId: String?
	public let step: Int?
	public let meter: String?
	public let model: String?
	public let fallback: Bool
	public let credential: String?
	public let costSource: String?
	public let adjusts: String?
	public let at: Int64

	public init(
		id: String,
		kind: Kind,
		microUsd: Int,
		baseMicroUsd: Int? = nil,
		ref: String,
		agentId: String? = nil,
		agentName: String? = nil,
		turnId: String? = nil,
		step: Int? = nil,
		meter: String? = nil,
		model: String? = nil,
		fallback: Bool = false,
		credential: String? = nil,
		costSource: String? = nil,
		adjusts: String? = nil,
		at: Int64
	) {
		self.id = id
		self.kind = kind
		self.microUsd = microUsd
		self.baseMicroUsd = baseMicroUsd
		self.ref = ref
		self.agentId = agentId
		self.agentName = agentName
		self.turnId = turnId
		self.step = step
		self.meter = meter
		self.model = model
		self.fallback = fallback
		self.credential = credential
		self.costSource = costSource
		self.adjusts = adjusts
		self.at = at
	}
}

/// `GET /api/v1/orgs/:orgId/usage/ledger`.
public struct LedgerEntriesResponse: Codable, Hashable, Sendable {
	public let items: [LedgerEntry]
	public let total: Int
	public let page: Int
	public let pageSize: Int

	public init(items: [LedgerEntry], total: Int, page: Int, pageSize: Int) {
		self.items = items
		self.total = total
		self.page = page
		self.pageSize = pageSize
	}
}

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
		[apiKey, gatewayToken].compactMap { $0 }.reduce(message) { text, secret in
			text.replacingOccurrences(of: secret, with: "[redacted]")
		}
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
