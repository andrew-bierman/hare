import Foundation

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
