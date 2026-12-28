import Foundation

/// A recurring prompt stored on an agent instance (`listScheduledTasks` RPC). Timestamps are epoch
/// milliseconds, like every other time from hare.
public struct ScheduledTask: Codable, Hashable, Sendable, Identifiable {
	public let id: String
	public let name: String
	public let prompt: String
	public let schedule: String
	/// The IANA timezone the task runs in, or nil for an interval schedule or one with an inline timezone.
	public let timezone: String?
	public let enabled: Bool
	/// When the armed task will next fire; nil while paused, unarmed, or unknown.
	public let nextRunAt: Int?
	public let lastRunAt: Int?
	/// Why the last run failed, cleared once the task is rearmed.
	public let lastError: String?
	/// The workflow this task starts, or nil when it runs a chat turn.
	public let workflow: String?

	public init(
		id: String,
		name: String,
		prompt: String,
		schedule: String,
		timezone: String? = nil,
		enabled: Bool = true,
		nextRunAt: Int? = nil,
		lastRunAt: Int? = nil,
		lastError: String? = nil,
		workflow: String? = nil
	) {
		self.id = id
		self.name = name
		self.prompt = prompt
		self.schedule = schedule
		self.timezone = timezone
		self.enabled = enabled
		self.nextRunAt = nextRunAt
		self.lastRunAt = lastRunAt
		self.lastError = lastError
		self.workflow = workflow
	}

	public var nextRunDate: Date? {
		nextRunAt.map { Date(timeIntervalSince1970: Double($0) / 1000) }
	}

	public var lastRunDate: Date? {
		lastRunAt.map { Date(timeIntervalSince1970: Double($0) / 1000) }
	}

	/// What firing this task starts: a chat turn or one of the agent's workflows.
	public var runTarget: ScheduledTaskRunTarget {
		workflow.map { .workflow($0) } ?? .chat
	}

	/// A copy with just `enabled` replaced, for pausing or resuming before the server confirms.
	public func settingEnabled(_ enabled: Bool) -> ScheduledTask {
		ScheduledTask(
			id: id,
			name: name,
			prompt: prompt,
			schedule: schedule,
			timezone: timezone,
			enabled: enabled,
			nextRunAt: enabled ? nextRunAt : nil,
			lastRunAt: lastRunAt,
			lastError: lastError,
			workflow: workflow
		)
	}
}

/// What a scheduled task runs when it fires.
public enum ScheduledTaskRunTarget: Hashable, Sendable {
	case chat
	case workflow(String)

	/// The wire value: nil for a chat turn, otherwise the workflow name.
	public var workflowName: String? {
		switch self {
		case .chat: nil
		case .workflow(let name): name
		}
	}

	public init(workflow: String?) {
		self = workflow.map { .workflow($0) } ?? .chat
	}
}

/// The input to `createScheduledTask`: every field the server requires plus optional timezone and workflow.
public struct CreateScheduledTaskInput: Codable, Hashable, Sendable {
	public var name: String
	public var prompt: String
	public var schedule: String
	/// Omitted lets the agent's timezone apply (and is dropped for interval schedules).
	public var timezone: String?
	/// Nil for a chat turn; a workflow name for one of the agent's workflows.
	public var workflow: String?

	public init(
		name: String,
		prompt: String,
		schedule: String,
		timezone: String? = nil,
		workflow: String? = nil
	) {
		self.name = name
		self.prompt = prompt
		self.schedule = schedule
		self.timezone = timezone
		self.workflow = workflow
	}
}

/// The input to `updateScheduledTask`: only set fields are sent. `workflow` is special: nil leaves the
/// saved run target alone, `.chat` sends an explicit null to return to a chat turn, and `.workflow(name)`
/// switches to that workflow.
public struct UpdateScheduledTaskInput: Hashable, Sendable {
	public var id: String
	public var name: String?
	public var prompt: String?
	public var schedule: String?
	public var timezone: String?
	public var enabled: Bool?
	public var workflow: ScheduledTaskRunTarget?

	public init(
		id: String,
		name: String? = nil,
		prompt: String? = nil,
		schedule: String? = nil,
		timezone: String? = nil,
		enabled: Bool? = nil,
		workflow: ScheduledTaskRunTarget? = nil
	) {
		self.id = id
		self.name = name
		self.prompt = prompt
		self.schedule = schedule
		self.timezone = timezone
		self.enabled = enabled
		self.workflow = workflow
	}
}

extension UpdateScheduledTaskInput: Codable {
	private enum CodingKeys: String, CodingKey {
		case id, name, prompt, schedule, timezone, enabled, workflow
	}

	public init(from decoder: any Decoder) throws {
		let container = try decoder.container(keyedBy: CodingKeys.self)
		id = try container.decode(String.self, forKey: .id)
		name = try container.decodeIfPresent(String.self, forKey: .name)
		prompt = try container.decodeIfPresent(String.self, forKey: .prompt)
		schedule = try container.decodeIfPresent(String.self, forKey: .schedule)
		timezone = try container.decodeIfPresent(String.self, forKey: .timezone)
		enabled = try container.decodeIfPresent(Bool.self, forKey: .enabled)
		if container.contains(.workflow) {
			if try container.decodeNil(forKey: .workflow) {
				workflow = .chat
			} else {
				workflow = .workflow(try container.decode(String.self, forKey: .workflow))
			}
		} else {
			workflow = nil
		}
	}

	public func encode(to encoder: any Encoder) throws {
		var container = encoder.container(keyedBy: CodingKeys.self)
		try container.encode(id, forKey: .id)
		try container.encodeIfPresent(name, forKey: .name)
		try container.encodeIfPresent(prompt, forKey: .prompt)
		try container.encodeIfPresent(schedule, forKey: .schedule)
		try container.encodeIfPresent(timezone, forKey: .timezone)
		try container.encodeIfPresent(enabled, forKey: .enabled)
		if let workflow {
			switch workflow {
			case .chat:
				// Explicit null means "go back to a chat turn"; omitting the key keeps the saved target.
				try container.encodeNil(forKey: .workflow)
			case .workflow(let name):
				try container.encode(name, forKey: .workflow)
			}
		}
	}
}

extension UpdateScheduledTaskInput {
	/// Mirrors the web form's `workflowChange`: send `workflow` only when the chosen run target differs
	/// from the task's saved workflow name (nil means a chat turn).
	public static func workflowChange(
		chosen: ScheduledTaskRunTarget,
		saved: String?
	) -> ScheduledTaskRunTarget? {
		switch chosen {
		case .chat:
			saved == nil ? nil : .chat
		case .workflow(let name):
			name == saved ? nil : .workflow(name)
		}
	}
}
