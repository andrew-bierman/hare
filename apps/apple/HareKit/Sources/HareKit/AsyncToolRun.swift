import Foundation

/// A background (async) tool run under a parent tool call (`#706`), built from `hare_async_tool_event`
/// frames and `listAsyncTools` RPC hydration.
public struct AsyncToolRun: Identifiable, Hashable, Sendable, Decodable {
	public enum Status: String, Sendable, Decodable {
		case running
		case completed
		case timedOut = "timed_out"
		case failed
		case cancelled
	}

	public var id: String { handleId }
	public let handleId: String
	public let threadId: String
	public let toolCallId: String
	public let toolName: String
	public let serverId: String?
	public private(set) var status: Status
	public let startedAt: Double
	public let deadlineAt: Double
	public private(set) var endedAt: Double?
	public private(set) var summary: String?
	public private(set) var error: String?

	public init(
		handleId: String,
		threadId: String,
		toolCallId: String,
		toolName: String,
		serverId: String? = nil,
		status: Status = .running,
		startedAt: Double,
		deadlineAt: Double,
		endedAt: Double? = nil,
		summary: String? = nil,
		error: String? = nil
	) {
		self.handleId = handleId
		self.threadId = threadId
		self.toolCallId = toolCallId
		self.toolName = toolName
		self.serverId = serverId
		self.status = status
		self.startedAt = startedAt
		self.deadlineAt = deadlineAt
		self.endedAt = endedAt
		self.summary = summary
		self.error = error
	}

	public static func elapsedText(from startedAtMs: Double, to endMs: Double) -> String {
		let totalSeconds = max(0, Int((endMs - startedAtMs) / 1000.0))
		let minutes = totalSeconds / 60
		let seconds = totalSeconds % 60
		return minutes > 0 ? "\(minutes)m \(seconds)s" : "\(seconds)s"
	}
}

/// Every background tool run in a thread, by parent tool call, newest first.
public struct AsyncToolRuns: Sendable {
	private var runs: [String: AsyncToolRun] = [:]
	private var runIDsByToolCall: [String: [String]] = [:]

	public init() {}

	public func runs(forToolCall toolCallId: String) -> [AsyncToolRun] {
		guard let ids = runIDsByToolCall[toolCallId] else { return [] }
		return ids.compactMap { runs[$0] }
	}

	public var isEmpty: Bool { runs.isEmpty }

	public mutating func replaceAll(_ items: [AsyncToolRun]) {
		runs.removeAll(keepingCapacity: true)
		runIDsByToolCall.removeAll(keepingCapacity: true)
		runs.reserveCapacity(items.count)
		for item in items {
			if let previous = runs.updateValue(item, forKey: item.handleId) {
				if previous.toolCallId != item.toolCallId {
					runIDsByToolCall[previous.toolCallId]?.removeAll { $0 == item.handleId }
					runIDsByToolCall[item.toolCallId, default: []].append(item.handleId)
				}
			} else {
				runIDsByToolCall[item.toolCallId, default: []].append(item.handleId)
			}
		}
	}

	/// Applies one `hare_async_tool_event` frame.
	public mutating func apply(_ frame: JSONValue) {
		guard let event = frame["event"],
			  let handleId = event["handleId"]?.string,
			  let threadId = event["threadId"]?.string,
			  let toolCallId = event["toolCallId"]?.string,
			  let toolName = event["toolName"]?.string,
			  let statusRaw = event["status"]?.string,
			  let status = AsyncToolRun.Status(rawValue: statusRaw),
			  let startedAt = event["startedAt"]?.number,
			  let deadlineAt = event["deadlineAt"]?.number
		else { return }
		let item = AsyncToolRun(
			handleId: handleId,
			threadId: threadId,
			toolCallId: toolCallId,
			toolName: toolName,
			serverId: event["serverId"]?.string,
			status: status,
			startedAt: startedAt,
			deadlineAt: deadlineAt,
			endedAt: event["endedAt"]?.number,
			summary: event["summary"]?.string,
			error: event["error"]?.string
		)
		if let existing = runs[handleId] {
			if existing.toolCallId != toolCallId {
				runIDsByToolCall[existing.toolCallId]?.removeAll { $0 == handleId }
				runIDsByToolCall[toolCallId, default: []].insert(handleId, at: 0)
			}
		} else {
			runIDsByToolCall[toolCallId, default: []].insert(handleId, at: 0)
		}
		runs[handleId] = item
	}
}
