import Foundation

/// `GET /api/v1/admin/me`.
public struct IsPlatformAdminResponse: Codable, Hashable, Sendable {
	public let isPlatformAdmin: Bool

	public init(isPlatformAdmin: Bool) {
		self.isPlatformAdmin = isPlatformAdmin
	}
}

/// `GET /api/v1/admin/orgs` item.
public struct AdminOrg: Codable, Identifiable, Hashable, Sendable {
	public let id: String
	public let name: String
	public let slug: String
	public let createdAt: Int64
	public let balanceMicroUsd: Int
	public let dailyCapMicroUsd: Int?
	public let markupBps: Int
	public let voiceEnabled: Bool
	public let status: UsageSummary.Status

	public init(
		id: String,
		name: String,
		slug: String,
		createdAt: Int64 = 0,
		balanceMicroUsd: Int,
		dailyCapMicroUsd: Int? = nil,
		markupBps: Int = 10_000,
		voiceEnabled: Bool = true,
		status: UsageSummary.Status = .active
	) {
		self.id = id
		self.name = name
		self.slug = slug
		self.createdAt = createdAt
		self.balanceMicroUsd = balanceMicroUsd
		self.dailyCapMicroUsd = dailyCapMicroUsd
		self.markupBps = markupBps
		self.voiceEnabled = voiceEnabled
		self.status = status
	}
}

/// `GET /api/v1/admin/reconcile-runs` item.
public struct AdminReconcileRun: Codable, Identifiable, Hashable, Sendable {
	public enum Status: String, Codable, Sendable {
		case ok
		case drift
	}

	public let id: String
	public let windowStart: Int64
	public let windowEnd: Int64
	public let organizationId: String
	public let organizationName: String
	public let ledgerBaseMicroUsd: Int
	public let gatewayMicroUsd: Int?
	public let gatewayChecked: Bool
	public let balanceDriftMicroUsd: Int
	public let status: Status
	public let at: Int64

	public init(
		id: String,
		windowStart: Int64 = 0,
		windowEnd: Int64 = 0,
		organizationId: String,
		organizationName: String,
		ledgerBaseMicroUsd: Int,
		gatewayMicroUsd: Int? = nil,
		gatewayChecked: Bool = true,
		balanceDriftMicroUsd: Int,
		status: Status,
		at: Int64
	) {
		self.id = id
		self.windowStart = windowStart
		self.windowEnd = windowEnd
		self.organizationId = organizationId
		self.organizationName = organizationName
		self.ledgerBaseMicroUsd = ledgerBaseMicroUsd
		self.gatewayMicroUsd = gatewayMicroUsd
		self.gatewayChecked = gatewayChecked
		self.balanceDriftMicroUsd = balanceDriftMicroUsd
		self.status = status
		self.at = at
	}
}

/// `POST /api/v1/admin/orgs/:orgId/grant`.
public struct GrantCreditsResponse: Codable, Hashable, Sendable {
	public let posted: Bool
	public let microUsd: Int
	public let ref: String

	public init(posted: Bool, microUsd: Int, ref: String) {
		self.posted = posted
		self.microUsd = microUsd
		self.ref = ref
	}
}

/// `PATCH /api/v1/admin/orgs/:orgId/caps`.
public struct SetOrgCapsResponse: Codable, Hashable, Sendable {
	public let ok: Bool
	public let dailyCapMicroUsd: Int?
	public let markupBps: Int

	public init(ok: Bool = true, dailyCapMicroUsd: Int?, markupBps: Int) {
		self.ok = ok
		self.dailyCapMicroUsd = dailyCapMicroUsd
		self.markupBps = markupBps
	}
}

/// `PATCH /api/v1/admin/orgs/:orgId/status`.
public struct SetOrgSuspendedResponse: Codable, Hashable, Sendable {
	public let ok: Bool
	public let status: UsageSummary.Status

	public init(ok: Bool = true, status: UsageSummary.Status) {
		self.ok = ok
		self.status = status
	}
}

/// `PATCH /api/v1/admin/orgs/:orgId/voice`.
public struct SetOrgVoiceResponse: Codable, Hashable, Sendable {
	public let ok: Bool
	public let voiceEnabled: Bool

	public init(ok: Bool = true, voiceEnabled: Bool) {
		self.ok = ok
		self.voiceEnabled = voiceEnabled
	}
}
