import Foundation

/// What an agent is doing in this member's thread, in the few words a watch, a TV or a car has room for.
public enum AgentRunState: Hashable, Sendable {
	case connecting
	/// The agent can't be reached; the session keeps retrying.
	case unreachable(String)
	case idle
	/// The newest message is the member's and no reply is known to be running: one is starting, or the last one
	/// failed or was stopped. Over HTTP a turn started on another device looks like this until its reply is stored.
	case awaitingReply
	case working(String)
	/// A tool call waits for the member to approve it; holds the tool's name.
	case needsApproval(String)
	case failed(String)

	public var title: String {
		switch self {
		case .connecting: "Connecting"
		case .unreachable: "Can't Reach Agent"
		case .idle: "Idle"
		case .awaitingReply: "No Reply Yet"
		case .working(let activity): activity
		case .needsApproval: "Needs Approval"
		case .failed: "Failed"
		}
	}

	/// More than the title says, when there is more.
	public var detail: String? {
		switch self {
		case .unreachable(let reason), .failed(let reason): reason
		case .needsApproval(let tool): "Approve \(tool) in Hare on iPhone, iPad, Mac or the web."
		case .connecting, .idle, .awaitingReply, .working: nil
		}
	}

	public var systemImage: String {
		switch self {
		case .connecting: "ellipsis.circle"
		case .unreachable: "wifi.exclamationmark"
		case .idle: "checkmark.circle"
		case .awaitingReply: "clock"
		case .working: "sparkles"
		case .needsApproval: "hand.raised"
		case .failed: "exclamationmark.triangle"
		}
	}

	public var isWorking: Bool {
		if case .working = self { return true }
		return false
	}
}

extension ChatSession {
	/// The run state of this thread, from what the agent has sent.
	public var runState: AgentRunState {
		guard status == .connected, hasThread || isBusy else {
			return connectionError.map(AgentRunState.unreachable) ?? .connecting
		}
		if isBusy { return .working(Self.activity(of: streaming)) }
		let last: UIMessage? = (older.isEmpty && streaming == nil) ? messages.last : shown.last
		if let parts = last?.parts {
			for raw in parts {
				guard let type = raw["type"]?.string, type == "dynamic-tool" || type.hasPrefix("tool-") else {
					continue
				}
				if case .tool(let tool) = UIPart(raw), tool.needsApproval {
					return .needsApproval(UIPart.toolTitle(tool.name))
				}
			}
		}
		if let errorText { return .failed(errorText) }
		return last?.role == .user ? .awaitingReply : .idle
	}

	/// What the reply in progress is doing now, from its newest part.
	private static func activity(of reply: UIMessage?) -> String {
		guard let parts = reply?.parts else { return "Thinking" }
		for raw in parts.reversed() {
			switch UIPart(raw) {
			case .text: return "Replying"
			case .tool(let tool) where !tool.isFinished: return "Using \(UIPart.toolTitle(tool.name))"
			case .data("agent-progress", let data): return AgentProgress(data).text
			case .stepStart, .data: continue
			default: return "Thinking"
			}
		}
		return "Thinking"
	}
}
