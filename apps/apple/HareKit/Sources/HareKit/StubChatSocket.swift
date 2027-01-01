import Foundation

/// A socket that answers every message with a short canned reply, for previews. It also answers the memory
/// and MCP callables; any other call goes unanswered.
public actor StubChatSocket: ChatSocket {
	private var inbox: [String] = []
	private var inboxHead = 0
	private var waiter: CheckedContinuation<String, any Error>?
	private var closed = false
	private var memory = ""
	private let thread: [UIMessage]
	private var mcpServers: [McpServerStatus]

	/// Whether the next reply fails, as a provider error does. Only the first one can.
	private var nextReplyFails: Bool

	public init(
		mcpServers: [McpServerStatus] = [], firstReplyFails: Bool = false, thread: [UIMessage] = [],
		initialFrames: [JSONValue] = []
	) {
		self.mcpServers = mcpServers
		nextReplyFails = firstReplyFails
		self.thread = thread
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
		let chunks: [JSONValue] = [
			["type": "start", "messageId": .string(UUID().uuidString)], ["type": "start-step"],
			["type": "text-start", "id": "t"], ["type": "text-delta", "id": "t", "delta": "Hello from the **stub** agent."],
			["type": "text-end", "id": "t"], ["type": "finish-step"], ["type": "finish", "finishReason": "stop"],
		]
		for chunk in chunks {
			deliver(JSONValue.object(["type": "cf_agent_use_chat_response", "id": id, "body": .string(chunk.jsonString), "done": false]).jsonString)
		}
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
		if inboxHead < inbox.count {
			let next = inbox[inboxHead]
			inbox[inboxHead] = ""
			inboxHead += 1
			if inboxHead == inbox.count {
				inbox.removeAll(keepingCapacity: true)
				inboxHead = 0
			} else if inboxHead >= 32, inboxHead * 2 >= inbox.count {
				inbox.removeFirst(inboxHead)
				inboxHead = 0
			}
			return next
		}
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
