import Foundation

/// What started a workflow run (`packages/definition/src/workflow.ts`).
public enum WorkflowRunTrigger: String, Codable, Hashable, Sendable, CaseIterable {
	case api
	case schedule
	case webhook

	public var displayLabel: String {
		switch self {
		case .api: "Started by you"
		case .schedule: "Started by a schedule"
		case .webhook: "Started by the webhook"
		}
	}
}

/// Lifecycle state of a workflow run.
public enum WorkflowRunStatus: String, Codable, Hashable, Sendable, CaseIterable {
	case queued
	case running
	case waiting
	case completed
	case failed
	case cancelled

	/// Whether the run can still change state and should continue polling.
	public var isActive: Bool {
		switch self {
		case .queued, .running, .waiting: true
		case .completed, .failed, .cancelled: false
		}
	}

	public var displayLabel: String {
		switch self {
		case .queued: "Starting"
		case .running: "Running"
		case .waiting: "Waiting"
		case .completed: "Completed"
		case .failed: "Failed"
		case .cancelled: "Cancelled"
		}
	}
}

/// Kind of step inside a DAG workflow.
public enum WorkflowStepType: String, Codable, Hashable, Sendable, CaseIterable {
	case agent
	case approval
	case sleep
}

/// Lifecycle state of one workflow step.
public enum WorkflowStepStatus: String, Codable, Hashable, Sendable, CaseIterable {
	case pending
	case running
	case waiting
	case completed
	case skipped
	case failed
	case cancelled

	public var displayLabel: String {
		switch self {
		case .pending: "Not started"
		case .running: "Running"
		case .waiting: "Waiting"
		case .completed: "Completed"
		case .skipped: "Skipped"
		case .failed: "Failed"
		case .cancelled: "Cancelled"
		}
	}
}

/// One step's state and output inside a `WorkflowRunDetail`.
public struct WorkflowStepRun: Codable, Hashable, Sendable, Identifiable {
	public let id: String
	public let type: WorkflowStepType
	public let status: WorkflowStepStatus
	/// The agent's reply, or the approval prompt while waiting.
	public let text: String?
	/// Structured output when the step's agent has a response schema.
	public let output: JSONValue?
	public let error: String?
	public let costMicroUsd: Int
	/// Epoch milliseconds when the step started, if started.
	public let startedAt: Int64?
	/// Epoch milliseconds when the step ended, if finished.
	public let endedAt: Int64?

	public init(
		id: String,
		type: WorkflowStepType,
		status: WorkflowStepStatus,
		text: String? = nil,
		output: JSONValue? = nil,
		error: String? = nil,
		costMicroUsd: Int = 0,
		startedAt: Int64? = nil,
		endedAt: Int64? = nil
	) {
		self.id = id
		self.type = type
		self.status = status
		self.text = text
		self.output = output
		self.error = error
		self.costMicroUsd = costMicroUsd
		self.startedAt = startedAt
		self.endedAt = endedAt
	}

	/// True when this step is an approval gate paused waiting for the member's decision.
	public var isAwaitingApproval: Bool {
		type == .approval && status == .waiting
	}

	/// User-facing status label matching web (`apps/web/src/lib/workflow-runs.ts`).
	public var statusLabel: String {
		if isAwaitingApproval { return "Waiting for you" }
		if type == .approval && status == .completed { return "Approved" }
		return status.displayLabel
	}
}

/// Compact summary of one workflow run returned by `GET .../workflow-runs`.
public struct WorkflowRunSummary: Codable, Hashable, Sendable, Identifiable {
	public let runId: String
	public let agentId: Agent.ID
	public let workflow: String
	public let trigger: WorkflowRunTrigger
	public let status: WorkflowRunStatus
	public let error: String?
	public let costMicroUsd: Int
	/// Epoch milliseconds when the run was created.
	public let createdAt: Int64
	/// Epoch milliseconds when the run ended, if finished.
	public let endedAt: Int64?

	public var id: String { runId }

	public var createdDate: Date {
		Date(timeIntervalSince1970: Double(createdAt) / 1000)
	}

	public init(
		runId: String,
		agentId: Agent.ID,
		workflow: String,
		trigger: WorkflowRunTrigger,
		status: WorkflowRunStatus,
		error: String? = nil,
		costMicroUsd: Int = 0,
		createdAt: Int64,
		endedAt: Int64? = nil
	) {
		self.runId = runId
		self.agentId = agentId
		self.workflow = workflow
		self.trigger = trigger
		self.status = status
		self.error = error
		self.costMicroUsd = costMicroUsd
		self.createdAt = createdAt
		self.endedAt = endedAt
	}
}

/// Detailed view of one workflow run with its input and ordered steps.
public struct WorkflowRunDetail: Codable, Hashable, Sendable, Identifiable {
	public let runId: String
	public let agentId: Agent.ID
	public let workflow: String
	public let trigger: WorkflowRunTrigger
	public let status: WorkflowRunStatus
	public let error: String?
	public let costMicroUsd: Int
	public let createdAt: Int64
	public let endedAt: Int64?
	public let input: String
	public let steps: [WorkflowStepRun]

	public var id: String { runId }

	public var createdDate: Date {
		Date(timeIntervalSince1970: Double(createdAt) / 1000)
	}

	public var summary: WorkflowRunSummary {
		WorkflowRunSummary(
			runId: runId, agentId: agentId, workflow: workflow, trigger: trigger,
			status: status, error: error, costMicroUsd: costMicroUsd,
			createdAt: createdAt, endedAt: endedAt)
	}

	public init(
		runId: String,
		agentId: Agent.ID,
		workflow: String,
		trigger: WorkflowRunTrigger,
		status: WorkflowRunStatus,
		error: String? = nil,
		costMicroUsd: Int = 0,
		createdAt: Int64,
		endedAt: Int64? = nil,
		input: String,
		steps: [WorkflowStepRun]
	) {
		self.runId = runId
		self.agentId = agentId
		self.workflow = workflow
		self.trigger = trigger
		self.status = status
		self.error = error
		self.costMicroUsd = costMicroUsd
		self.createdAt = createdAt
		self.endedAt = endedAt
		self.input = input
		self.steps = steps
	}
}

public struct WorkflowRunsResponse: Codable, Hashable, Sendable {
	public let runs: [WorkflowRunSummary]

	public init(runs: [WorkflowRunSummary]) {
		self.runs = runs
	}
}

public struct StartWorkflowRunRequest: Codable, Hashable, Sendable {
	public let workflow: String
	public let input: String
	public let idempotencyKey: String?

	public init(workflow: String, input: String, idempotencyKey: String? = nil) {
		self.workflow = workflow
		self.input = input
		self.idempotencyKey = idempotencyKey
	}
}

public struct DecideWorkflowApprovalRequest: Codable, Hashable, Sendable {
	public let approved: Bool
	public let reason: String?

	public init(approved: Bool, reason: String? = nil) {
		self.approved = approved
		let trimmed = reason?.trimmingCharacters(in: .whitespacesAndNewlines)
		self.reason = trimmed?.isEmpty == false ? trimmed : nil
	}
}

/// Summary of a saved workflow parsed from an agent's definition (`definition.workflows`).
public struct AgentWorkflowStepSummary: Hashable, Sendable, Identifiable {
	public let id: String
	public let type: String
	public let prompt: String?
	public let next: String?

	public init(id: String, type: String, prompt: String? = nil, next: String? = nil) {
		self.id = id
		self.type = type
		self.prompt = prompt
		self.next = next
	}
}

public struct AgentWorkflowOption: Hashable, Sendable, Identifiable {
	public let name: String
	public let description: String?
	public let stepCount: Int
	public let steps: [AgentWorkflowStepSummary]

	public var id: String { name }

	public init(
		name: String,
		description: String? = nil,
		stepCount: Int = 0,
		steps: [AgentWorkflowStepSummary] = []
	) {
		self.name = name
		self.description = description
		self.stepCount = stepCount
		self.steps = steps
	}

	/// Extracts saved workflow summaries from a raw agent definition JSON value.
	public static func extract(from definition: JSONValue) -> [AgentWorkflowOption] {
		guard let items = definition["workflows"]?.array else { return [] }
		return items.compactMap { item in
			guard let name = item["name"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines),
				!name.isEmpty
			else { return nil }
			let description = item["description"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines)
			let rawSteps = item["steps"]?.array ?? []
			let steps: [AgentWorkflowStepSummary] = rawSteps.compactMap { step in
				guard let id = step["id"]?.string, let type = step["type"]?.string else { return nil }
				let prompt = step["prompt"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines)
				let next = step["next"]?.string
				return AgentWorkflowStepSummary(
					id: id,
					type: type,
					prompt: prompt?.isEmpty == false ? prompt : nil,
					next: next)
			}
			return AgentWorkflowOption(
				name: name,
				description: description?.isEmpty == false ? description : nil,
				stepCount: rawSteps.count,
				steps: steps)
		}
	}
}
