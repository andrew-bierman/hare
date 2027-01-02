import Foundation

/// A socket that answers every message with a short canned reply, for previews. It also answers the memory
/// and MCP callables; any other call goes unanswered.
public actor StubChatSocket: ChatSocket {
	private var inbox: [String] = []
	private var waiter: CheckedContinuation<String, any Error>?
	private var closed = false
	private var memory = ""
	private let thread: [UIMessage]
	/// Messages before `thread`, oldest first, for the history pager.
	private let olderThread: [UIMessage]
	private var mcpServers: [McpServerStatus]

	/// Whether the next reply fails, as a provider error does. Only the first one can.
	private var nextReplyFails: Bool
	/// Whether a reply arrives a line at a time over several seconds, as a model writes.
	private let repliesSlowly: Bool
	/// The slow reply being written, for Stop.
	private var slowReply: (id: JSONValue, task: Task<Void, any Error>)?

	public init(
		mcpServers: [McpServerStatus] = [], firstReplyFails: Bool = false, repliesSlowly: Bool = false,
		thread: [UIMessage] = [], olderThread: [UIMessage] = [], initialFrames: [JSONValue] = []
	) {
		self.mcpServers = mcpServers
		nextReplyFails = firstReplyFails
		self.repliesSlowly = repliesSlowly
		self.thread = thread
		self.olderThread = olderThread
		inbox = [
			#"{"type":"cf_agent_identity","name":"stub","agent":"hare-chat"}"#,
			JSONValue.object(["type": "cf_agent_chat_messages", "messages": .array(thread.map(\.json))]).jsonString,
		] + initialFrames.map(\.jsonString)
	}

	public func send(_ text: String) async throws {
		guard let frame = JSONValue.parse(text) else { return }
		if frame["type"] == "cf_agent_tool_approval" {
			answerApproval(of: frame["toolCallId"], approved: frame["approved"]?.bool == true)
			return
		}
		guard let id = frame["id"] else { return }
		if frame["type"] == "rpc" {
			if frame["method"] == "getHistoryPage", !olderThread.isEmpty {
				let request = frame["args"]?.array?.first
				let all = olderThread + thread
				let end = all.firstIndex { $0.id == request?["before"]?.string } ?? all.endIndex
				let start = max(0, end - Int(request?["limit"]?.number ?? 50))
				reply(to: id, with: [
					"messages": .array(all[start..<end].reversed().map(\.json)),
					"nextBefore": start > 0 ? .string(all[start].id) : .null,
				])
				return
			}
			answer(id: id, method: frame["method"]?.string ?? "", argument: frame["args"]?.array?.first?.string ?? "")
			return
		}
		guard frame["type"] == "cf_agent_use_chat_request" else { return }
		if nextReplyFails {
			nextReplyFails = false
			deliver(JSONValue.object([
				"type": "cf_agent_use_chat_response", "id": id, "body": "The stub model failed.", "error": true, "done": true,
			]).jsonString)
			return
		}
		if repliesSlowly {
			if UserDefaults.standard.bool(forKey: "XPos") {
				let words = (1...3000).map { $0 % 15 == 0 ? "word\($0).\n\n" : "word\($0) " }
				Task { try await streamReply(to: id, lines: words, pause: .milliseconds(30)) }
				return
			}
			let task = Task { try await streamReply(to: id, lines: (1...240).map { "Line \($0) of a slow reply.\n\n" }, pause: .milliseconds(750)) }
			slowReply = (id, task)
		} else {
			try await streamReply(to: id, lines: ["Hello from the **stub** agent."], pause: nil)
		}
	}

	private func streamReply(to id: JSONValue, lines: [String], pause: Duration?) async throws {
		func deliverChunk(_ chunk: JSONValue) {
			deliver(JSONValue.object([
				"type": "cf_agent_use_chat_response", "id": id, "body": .string(chunk.jsonString), "done": false,
			]).jsonString)
		}
		deliverChunk(["type": "start", "messageId": .string(UUID().uuidString)])
		deliverChunk(["type": "start-step"])
		deliverChunk(["type": "text-start", "id": "t"])
		for line in lines {
			deliverChunk(["type": "text-delta", "id": "t", "delta": .string(line)])
			if let pause { try await Task.sleep(for: pause) }
		}
		deliverChunk(["type": "text-end", "id": "t"])
		deliverChunk(["type": "finish-step"])
		deliverChunk(["type": "finish", "finishReason": "stop"])
		deliver(JSONValue.object(["type": "cf_agent_use_chat_response", "id": id, "body": "", "done": true]).jsonString)
	}

	/// Moves the waiting tool call on and says what happened, so the demo's Approve and Deny do something.
	private func answerApproval(of callID: JSONValue?, approved: Bool) {
		for message in thread {
			guard case .object(var object) = message.json, var parts = object["parts"]?.array,
				let index = parts.firstIndex(where: { $0["toolCallId"] == callID }),
				case .object(var part) = parts[index]
			else { continue }
			part["state"] = .string(approved ? "output-available" : "output-denied")
			if approved { part["output"] = ["sent": true] }
			parts[index] = .object(part)
			parts.append(["type": "text", "text": .string(approved ? "Sent to #team." : "Okay, I won't send it.")])
			object["parts"] = .array(parts)
			deliver(JSONValue.object(["type": "cf_agent_message_updated", "message": .object(object)]).jsonString)
		}
	}

	private func answer(id: JSONValue, method: String, argument: String) {
		switch method {
		case "getMemory":
			reply(to: id, with: .string(memory))
		case "setMemory":
			memory = argument
			reply(to: id, with: .string(memory))
		case "getMcpStatus":
			reply(to: id, with: .array(mcpServers.map(Self.json)))
		case "getSubAgentMcpStatus":
			reply(to: id, with: .array([]))
		case "getElicitations":
			reply(to: id, with: .array([]))
		case "stopReply":
			if let slowReply, !slowReply.task.isCancelled {
				slowReply.task.cancel()
				deliver(JSONValue.object([
					"type": "cf_agent_use_chat_response", "id": slowReply.id, "body": "", "done": true,
				]).jsonString)
			}
			reply(to: id, with: .bool(true))
		case "cancelTask":
			deliver(JSONValue.object([
				"type": "agent-tool-event", "parentToolCallId": "call-1",
				"event": ["kind": "aborted", "runId": .string(argument), "reason": "Cancelled"],
			]).jsonString)
			reply(to: id, with: .bool(true))
		case "pendingExecutions":
			reply(to: id, with: .array([]))
		case "connectMcpServer":
			// Retrying the failed server works; restarting any other one fails, so both outcomes can be shown.
			guard let index = mcpServers.firstIndex(where: { $0.name == argument }), mcpServers[index].state == .failed else {
				deliver(JSONValue.object([
					"type": "rpc", "id": id, "success": false, "error": "The server did not answer.",
				]).jsonString)
				return
			}
			let connected = McpServerStatus(name: argument, url: mcpServers[index].url, state: .ready)
			mcpServers[index] = connected
			reply(to: id, with: Self.json(connected))
		default:
			break
		}
	}

	private func reply(to id: JSONValue, with result: JSONValue) {
		deliver(JSONValue.object(["type": "rpc", "id": id, "success": true, "done": true, "result": result]).jsonString)
	}

	private static func json(_ status: McpServerStatus) -> JSONValue {
		[
			"name": .string(status.name), "url": .string(status.url), "state": .string(status.state.rawValue),
			"authUrl": status.authUrl.map { JSONValue.string($0) } ?? .null,
			"error": status.error.map { JSONValue.string($0) } ?? .null,
		]
	}

	public func receive() async throws -> String {
		if !inbox.isEmpty { return inbox.removeFirst() }
		if closed { throw URLError(.networkConnectionLost) }
		return try await withCheckedThrowingContinuation { waiter = $0 }
	}

	public nonisolated func close() {
		Task { await shut() }
	}

	private func shut() {
		closed = true
		waiter?.resume(throwing: URLError(.networkConnectionLost))
		waiter = nil
	}

	private func deliver(_ text: String) {
		if let waiter {
			self.waiter = nil
			waiter.resume(returning: text)
		} else {
			inbox.append(text)
		}
	}
}
