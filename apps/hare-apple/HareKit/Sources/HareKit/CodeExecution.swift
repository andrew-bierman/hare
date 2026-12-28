import Foundation

/// Structured status from a `tools.codeExecution` (`execute`) tool part's output.
/// Matches `codeRun` in `apps/hare-web/src/lib/chat-view.ts`.
public struct CodeRunOutput: Hashable, Sendable {
	public enum Status: String, Codable, Hashable, Sendable {
		case paused
		case rejected
		case error
		case completed
	}

	public let status: Status
	public let executionId: String

	public init(status: Status, executionId: String) {
		self.status = status
		self.executionId = executionId
	}
}

/// One pending tool call that a paused code execution run is waiting for approval on (`pendingExecutions` RPC).
public struct PendingCodeAction: Codable, Hashable, Sendable, Identifiable {
	public let executionId: String
	public let seq: Int
	public let connector: String
	public let method: String
	public let args: JSONValue?

	public var id: String { "\(executionId)#\(seq)" }

	public init(executionId: String, seq: Int, connector: String, method: String, args: JSONValue? = nil) {
		self.executionId = executionId
		self.seq = seq
		self.connector = connector
		self.method = method
		self.args = args
	}
}

/// Parses the refusal error returned when `approveExecution` or `rejectExecution` cannot apply a decision.
public enum CodeExecutionDecision {
	/// Returns the server's error text when `outcome.status == "error"`, or `nil` when applied.
	public static func error(from outcome: JSONValue) -> String? {
		guard outcome["status"]?.string == "error" else { return nil }
		return outcome["error"]?.string ?? "The decision was not applied."
	}
}
