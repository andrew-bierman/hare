import Foundation

// `GET /api/v1/orgs/{orgId}/activity`, mirroring `apiV1Activity` in @hare/definition. Counts and timings only.
// Its enums are open: a value a newer server adds decodes as `.unknown` instead of failing the whole response.

/// What started a run.
public enum RunTrigger: RawRepresentable, Codable, Hashable, Sendable {
	case chat, voice, api, schedule, webhook, subAgent
	case unknown(String)

	public init(rawValue: String) {
		switch rawValue {
		case "chat": self = .chat
		case "voice": self = .voice
		case "api": self = .api
		case "schedule": self = .schedule
		case "webhook": self = .webhook
		case "sub_agent": self = .subAgent
		default: self = .unknown(rawValue)
		}
	}

	public var rawValue: String {
		switch self {
		case .chat: "chat"
		case .voice: "voice"
		case .api: "api"
		case .schedule: "schedule"
		case .webhook: "webhook"
		case .subAgent: "sub_agent"
		case .unknown(let value): value
		}
	}
}

/// How a run stands. `interrupted` was cut off by the server; `aborted` was stopped by someone.
public enum RunStatus: RawRepresentable, Codable, Hashable, Sendable {
	case running, completed, error, aborted, interrupted
	case unknown(String)

	public init(rawValue: String) {
		switch rawValue {
		case "running": self = .running
		case "completed": self = .completed
		case "error": self = .error
		case "aborted": self = .aborted
		case "interrupted": self = .interrupted
		default: self = .unknown(rawValue)
		}
	}

	public var rawValue: String {
		switch self {
		case .running: "running"
		case .completed: "completed"
		case .error: "error"
		case .aborted: "aborted"
		case .interrupted: "interrupted"
		case .unknown(let value): value
		}
	}
}

/// How the latest delivery to a webhook endpoint went.
public enum WebhookDelivery: RawRepresentable, Codable, Hashable, Sendable {
	case accepted, duplicate, rejected
	case unknown(String)

	public init(rawValue: String) {
		switch rawValue {
		case "accepted": self = .accepted
		case "duplicate": self = .duplicate
		case "rejected": self = .rejected
		default: self = .unknown(rawValue)
		}
	}

	public var rawValue: String {
		switch self {
		case .accepted: "accepted"
		case .duplicate: "duplicate"
		case .rejected: "rejected"
		case .unknown(let value): value
		}
	}
}

/// Why a webhook delivery was rejected.
public enum WebhookRejection: RawRepresentable, Codable, Hashable, Sendable {
	case missingHeaders, invalidTimestamp, timestampOutOfWindow, noV1Signature, invalidSecret, signatureMismatch
	case memberLeft
	case unknown(String)

	public init(rawValue: String) {
		switch rawValue {
		case "missing_headers": self = .missingHeaders
		case "invalid_timestamp": self = .invalidTimestamp
		case "timestamp_out_of_window": self = .timestampOutOfWindow
		case "no_v1_signature": self = .noV1Signature
		case "invalid_secret": self = .invalidSecret
		case "signature_mismatch": self = .signatureMismatch
		case "member_left": self = .memberLeft
		default: self = .unknown(rawValue)
		}
	}

	public var rawValue: String {
		switch self {
		case .missingHeaders: "missing_headers"
		case .invalidTimestamp: "invalid_timestamp"
		case .timestampOutOfWindow: "timestamp_out_of_window"
		case .noV1Signature: "no_v1_signature"
		case .invalidSecret: "invalid_secret"
		case .signatureMismatch: "signature_mismatch"
		case .memberLeft: "member_left"
		case .unknown(let value): value
		}
	}
}

/// Identifies an activity row in a list. Not a plain string on purpose: a `List` that selects agents by their
/// string ID would otherwise take a run's or a tool's ID for an agent's.
public struct ActivityRowID: Hashable, Sendable {
	let parts: [String]
}

/// One run of an agent.
public struct ActivityRun: Codable, Hashable, Sendable {
	public let id: String
	public let agentId: Agent.ID
	public let agentName: String
	public let trigger: RunTrigger
	public let status: RunStatus
	/// The model the run asked for.
	public let model: String
	/// Epoch milliseconds, like every time here.
	public let startedAt: Int
	/// nil while running.
	public let endedAt: Int?
	/// nil while running.
	public let durationMs: Int?
	/// Input and output tokens so far.
	public let tokens: Int
	public let toolCalls: Int
	public let toolFailures: Int

	public init(
		id: String, agentId: Agent.ID, agentName: String, trigger: RunTrigger, status: RunStatus, model: String,
		startedAt: Int, endedAt: Int? = nil, durationMs: Int? = nil, tokens: Int = 0, toolCalls: Int = 0,
		toolFailures: Int = 0
	) {
		self.id = id
		self.agentId = agentId
		self.agentName = agentName
		self.trigger = trigger
		self.status = status
		self.model = model
		self.startedAt = startedAt
		self.endedAt = endedAt
		self.durationMs = durationMs
		self.tokens = tokens
		self.toolCalls = toolCalls
		self.toolFailures = toolFailures
	}

	public var rowID: ActivityRowID { ActivityRowID(parts: ["run", id]) }
	public var startDate: Date { Date(epochMilliseconds: startedAt) }
}

/// What an org's agents are doing and how it went over the last `days` days in the org's timezone.
public struct Activity: Codable, Hashable, Sendable {
	/// Finished runs in the window; tokens and tool counts cover running ones too.
	public struct Totals: Codable, Hashable, Sendable {
		public let runs: Int
		public let completed: Int
		/// `error` and `interrupted`.
		public let failed: Int
		/// `aborted`.
		public let stopped: Int
		/// Over completed runs; nil without one.
		public let medianDurationMs: Int?
		public let inputTokens: Int
		public let outputTokens: Int
		public let toolCalls: Int
		public let toolFailures: Int

		public init(
			runs: Int = 0, completed: Int = 0, failed: Int = 0, stopped: Int = 0, medianDurationMs: Int? = nil,
			inputTokens: Int = 0, outputTokens: Int = 0, toolCalls: Int = 0, toolFailures: Int = 0
		) {
			self.runs = runs
			self.completed = completed
			self.failed = failed
			self.stopped = stopped
			self.medianDurationMs = medianDurationMs
			self.inputTokens = inputTokens
			self.outputTokens = outputTokens
			self.toolCalls = toolCalls
			self.toolFailures = toolFailures
		}

		public var tokens: Int { inputTokens + outputTokens }
		/// Completed runs out of those that completed or failed: a run someone stopped is neither.
		public var successRate: Double? { ActivityFormat.rate(completed, of: completed + failed) }
		public var toolFailureRate: Double? { ActivityFormat.rate(toolFailures, of: toolCalls) }
	}

	public struct TopAgent: Codable, Hashable, Sendable {
		public let agentId: Agent.ID
		public let agentName: String
		public let runs: Int
		public let failed: Int
		public let tokens: Int
		public let lastRunAt: Int

		public init(agentId: Agent.ID, agentName: String, runs: Int, failed: Int, tokens: Int, lastRunAt: Int) {
			self.agentId = agentId
			self.agentName = agentName
			self.runs = runs
			self.failed = failed
			self.tokens = tokens
			self.lastRunAt = lastRunAt
		}

		public var rowID: ActivityRowID { ActivityRowID(parts: ["agent", agentId]) }
		public var lastRunDate: Date { Date(epochMilliseconds: lastRunAt) }
	}

	public struct Tool: Codable, Hashable, Sendable {
		public let tool: String
		/// The MCP server that offers the tool; nil for one of Hare's own.
		public let server: String?
		public let calls: Int
		public let failures: Int

		public init(tool: String, server: String?, calls: Int, failures: Int) {
			self.tool = tool
			self.server = server
			self.calls = calls
			self.failures = failures
		}

		public var rowID: ActivityRowID { ActivityRowID(parts: ["tool", server ?? "", tool]) }
		public var failureRate: Double? { ActivityFormat.rate(failures, of: calls) }
	}

	/// A webhook endpoint, or an agent whose schedule ran in the window.
	public struct Trigger: Codable, Hashable, Sendable {
		public let agentId: Agent.ID
		public let agentName: String
		public let kind: RunTrigger
		public let runs: Int
		public let failed: Int
		/// nil when it started no run in the window.
		public let lastRunAt: Int?
		/// Whether a webhook endpoint accepts events; nil for a schedule.
		public let enabled: Bool?
		/// nil for a schedule or before the first delivery.
		public let lastDelivery: WebhookDelivery?
		/// The latest rejected delivery, even after a later accepted one; nil without any.
		public let lastRejectedAt: Int?
		public let lastRejectionReason: WebhookRejection?

		public init(
			agentId: Agent.ID, agentName: String, kind: RunTrigger, runs: Int, failed: Int, lastRunAt: Int?,
			enabled: Bool? = nil, lastDelivery: WebhookDelivery? = nil, lastRejectedAt: Int? = nil,
			lastRejectionReason: WebhookRejection? = nil
		) {
			self.agentId = agentId
			self.agentName = agentName
			self.kind = kind
			self.runs = runs
			self.failed = failed
			self.lastRunAt = lastRunAt
			self.enabled = enabled
			self.lastDelivery = lastDelivery
			self.lastRejectedAt = lastRejectedAt
			self.lastRejectionReason = lastRejectionReason
		}

		public var rowID: ActivityRowID { ActivityRowID(parts: ["trigger", kind.rawValue, agentId]) }
		public var isOff: Bool { enabled == false }
		public var lastRunDate: Date? { lastRunAt.map { Date(epochMilliseconds: $0) } }
		public var lastRejectedDate: Date? { lastRejectedAt.map { Date(epochMilliseconds: $0) } }
	}

	public struct Day: Codable, Hashable, Sendable {
		/// `YYYY-MM-DD` in the response's `timeZone`.
		public let date: String
		public let runs: Int
		public let failed: Int
		public let tokens: Int

		public init(date: String, runs: Int, failed: Int, tokens: Int) {
			self.date = date
			self.runs = runs
			self.failed = failed
			self.tokens = tokens
		}
	}

	public let timeZone: String
	public let days: Int
	/// Runs in progress, newest first.
	public let live: [ActivityRun]
	/// The latest finished runs, newest first.
	public let recent: [ActivityRun]
	public let totals: Totals
	/// Busiest first.
	public let topAgents: [TopAgent]
	/// Most used first.
	public let tools: [Tool]
	/// Latest activity first.
	public let triggers: [Trigger]
	/// Oldest first, ending today.
	public let daily: [Day]

	public init(
		timeZone: String = "UTC", days: Int = 7, live: [ActivityRun] = [], recent: [ActivityRun] = [],
		totals: Totals = Totals(), topAgents: [TopAgent] = [], tools: [Tool] = [], triggers: [Trigger] = [],
		daily: [Day] = []
	) {
		self.timeZone = timeZone
		self.days = days
		self.live = live
		self.recent = recent
		self.totals = totals
		self.topAgents = topAgents
		self.tools = tools
		self.triggers = triggers
		self.daily = daily
	}

	/// Whether the org has any run to show, now or earlier.
	public var hasRuns: Bool {
		!live.isEmpty || !recent.isEmpty || !topAgents.isEmpty || totals.runs > 0
	}

	/// Whether the per-day chart would show anything but zeros.
	public var hasDailyTokens: Bool { daily.contains { $0.tokens > 0 } }
}

extension Date {
	fileprivate init(epochMilliseconds: Int) {
		self.init(timeIntervalSince1970: Double(epochMilliseconds) / 1000)
	}
}
