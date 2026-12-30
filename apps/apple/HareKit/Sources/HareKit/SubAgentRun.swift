import Foundation

/// A sub-agent run under a parent tool call (A13), built from `agent-tool-event` frames: `started`, the child's
/// own `UIMessageChunk`s as `chunk` bodies, then `finished`, `error`, `aborted` or `interrupted`.
public struct SubAgentRun: Identifiable, Hashable, Sendable {
	public enum Status: String, Sendable {
		case running, completed, error, aborted, interrupted
	}

	public let id: String
	public let parentToolCallId: String
	public private(set) var name: String
	public private(set) var status: Status = .running
	public private(set) var summary: String?
	public private(set) var error: String?
	public private(set) var reason: String?
	/// The child's reply so far, reduced from its chunks.
	public private(set) var message: UIMessage

	public init(id: String, parentToolCallId: String, name: String) {
		self.id = id
		self.parentToolCallId = parentToolCallId
		self.name = name
		message = UIMessage(id: id, role: .assistant, parts: [])
	}

	/// The latest `data-agent-progress` the child reported: phase, message and fraction (0…1).
	public var progress: AgentProgress? {
		for raw in message.parts.reversed() {
			if raw["type"]?.string == "data-agent-progress" {
				return AgentProgress(raw["data"] ?? .null)
			}
		}
		return nil
	}

	/// The child's streamed text, for a live preview while it runs.
	public var text: String { message.text }

	public static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.id == rhs.id && lhs.status == rhs.status && lhs.message == rhs.message && lhs.summary == rhs.summary
			&& lhs.error == rhs.error
	}

	public func hash(into hasher: inout Hasher) { hasher.combine(id) }

	fileprivate var reducer: MessageStreamReducer?

	fileprivate mutating func apply(_ event: JSONValue) {
		switch event["kind"]?.string {
		case "started":
			if let display = event["display"]?["name"]?.string { name = display }
		case "chunk":
			guard let body = event["body"]?.string, let chunk = JSONValue.parse(body) else { return }
			var reducer = reducer ?? MessageStreamReducer(messageId: id)
			reducer.apply(chunk)
			self.reducer = reducer
			message = reducer.message
		case "finished":
			status = .completed
			summary = event["summary"]?.string
		case "error":
			status = .error
			error = event["error"]?.string
		case "aborted":
			status = .aborted
			reason = event["reason"]?.string
		case "interrupted":
			status = .interrupted
			error = event["error"]?.string
			reason = event["reason"]?.string
		default:
			break
		}
	}
}

/// `data-agent-progress`: ephemeral progress a (sub-)agent reports.
public struct AgentProgress: Hashable, Sendable {
	public let phase: String?
	public let message: String?
	public let fraction: Double?

	public init(_ data: JSONValue) {
		phase = data["phase"]?.string
		message = data["message"]?.string
		fraction = data["fraction"]?.number
	}

	/// "Searching · 3 of 5 · 60%", as the web chat shows it.
	public var text: String {
		var result = ""
		if let phase, !phase.isEmpty {
			result = phase
		}
		if let message, !message.isEmpty {
			if !result.isEmpty { result.append(" · ") }
			result.append(message)
		}
		if let fraction {
			if !result.isEmpty { result.append(" · ") }
			result.append("\(Int((fraction * 100).rounded()))%")
		}
		return result.isEmpty ? "Working…" : result
	}
}

/// Every sub-agent run in a thread, by parent tool call, in the order they started.
public struct SubAgentRuns: Sendable {
	private var runs: [String: SubAgentRun] = [:]
	private var runIDsByParent: [String: [String]] = [:]
	/// Every run id in start order, so `runningRuns` keeps the order the tasks started.
	private var startOrder: [String] = []

	public init() {}

	public func runs(forToolCall toolCallId: String) -> [SubAgentRun] {
		guard let ids = runIDsByParent[toolCallId] else { return [] }
		return ids.compactMap { runs[$0] }
	}

	/// Runs still working, in the order they started: the ones the thread shows with Stop.
	public var runningRuns: [SubAgentRun] {
		startOrder.compactMap { runs[$0] }.filter { $0.status == .running }
	}

	public var isEmpty: Bool { runs.isEmpty }

	/// Applies one `agent-tool-event` frame.
	public mutating func apply(_ frame: JSONValue) {
		guard let event = frame["event"], let runId = event["runId"]?.string else { return }
		if runs[runId] == nil {
			guard let parent = frame["parentToolCallId"]?.string else { return }
			runs[runId] = SubAgentRun(id: runId, parentToolCallId: parent, name: event["agentType"]?.string ?? "Sub-agent")
			runIDsByParent[parent, default: []].append(runId)
			startOrder.append(runId)
		}
		runs[runId]?.apply(event)
	}
}
