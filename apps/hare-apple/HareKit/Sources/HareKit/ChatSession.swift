import Foundation
import Observation

public enum ChatError: LocalizedError, Equatable {
	case notConnected
	case call(String)

	public var errorDescription: String? {
		switch self {
		case .notConnected: "Not connected to the agent."
		case .call(let message): message
		}
	}
}

/// One member's thread with an agent over the agent WebSocket (`docs/revamp/05-client-protocol.md`): the
/// frames `useAgentChat` uses, plus the `rpc` callables for queued messages, history and message times.
/// Sending while a reply runs is allowed; the agent queues the message, and it can be withdrawn.
@MainActor
@Observable
public final class ChatSession {
	public enum Status: Equatable, Sendable {
		case connecting, connected, reconnecting
	}

	public private(set) var status: Status = .connecting
	/// The thread the agent sent (its verbatim window), plus messages sent since.
	public private(set) var messages: [UIMessage] = []
	/// Older messages paged in through `getHistoryPage`, oldest first.
	public private(set) var older: [UIMessage] = []
	/// Messages waiting behind the reply in progress.
	public private(set) var queuedIDs: Set<String> = []
	/// Sub-agent runs under this thread's tool calls (`agent-tool-event`), live while this socket is open.
	public private(set) var subAgents = SubAgentRuns()
	/// The reply streaming now, as the chunks so far describe it.
	public private(set) var streaming: UIMessage?
	/// The last turn's error, until the next send or retry.
	public private(set) var errorText: String?
	/// Why the socket is not connected yet, until the agent answers; shown instead of a bare spinner.
	public private(set) var connectionError: String?
	public private(set) var hasOlder = true
	public private(set) var isLoadingOlder = false
	/// When each shown message was written.
	public private(set) var times: [String: Date] = [:]
	/// Whether the agent takes calls: voice on in its definition and for the org (`getSettings`).
	public private(set) var voiceEnabled = false
	/// The unsent message, kept per agent across launches.
	public var draft: String {
		didSet { defaults.set(draft, forKey: draftKey) }
	}

	public static let pageSize = 50
	/// Id prefix of the summary message a compaction shows in place of older messages.
	public static let summaryPrefix = "compaction_"

	private let connector: ChatConnector
	private let defaults: UserDefaults
	private let draftKey: String
	private let retryDelay: @Sendable (Int) -> Duration
	private var socket: (any ChatSocket)?
	private var connectedBefore = false
	private var reducers: [String: MessageStreamReducer] = [:]
	private var activeRequestID: String?
	/// Requests sent and not yet done, in order, with the user message each carried.
	private var openRequests: [(request: String, message: String?)] = []
	private var calls: [String: CheckedContinuation<JSONValue, any Error>] = [:]

	public init(
		agentID: String, connector: @escaping ChatConnector, defaults: UserDefaults = .standard,
		retryDelay: @escaping @Sendable (Int) -> Duration = { attempt in .seconds(min(1 << min(attempt, 4), 15)) }
	) {
		self.connector = connector
		self.defaults = defaults
		self.retryDelay = retryDelay
		draftKey = "hare.draft.\(agentID)"
		draft = defaults.string(forKey: draftKey) ?? ""
	}

	/// Whether a reply runs or a sent message waits for one.
	public var isBusy: Bool {
		activeRequestID != nil || !openRequests.isEmpty
	}

	/// The thread to draw: paged-in older messages ahead of the live window, the reply in progress ahead
	/// of the messages queued behind it.
	public var shown: [UIMessage] {
		var list: [UIMessage]
		if older.isEmpty {
			list = messages
		} else {
			let recent = recentWindow
			let live = Set(recent.map(\.id))
			list = older.filter { !live.contains($0.id) } + recent
		}
		if let streaming {
			if let index = list.firstIndex(where: { $0.id == streaming.id }) {
				list[index] = streaming
			} else {
				list.insert(streaming, at: list.firstIndex { queuedIDs.contains($0.id) } ?? list.endIndex)
			}
		}
		return list
	}

	/// The messages after the newest compaction summary: the window the agent keeps verbatim.
	private var recentWindow: [UIMessage] {
		guard let last = messages.lastIndex(where: { $0.id.hasPrefix(Self.summaryPrefix) }) else { return messages }
		return Array(messages[(last + 1)...])
	}

	/// The newest assistant message, when the last turn can be retried.
	public var canRetry: Bool {
		!isBusy && (errorText != nil || shown.last?.role == .assistant)
	}

	// MARK: - Connection

	/// Connects, and reconnects with a fresh token whenever the socket drops, until the task is cancelled.
	public func run() async {
		var attempt = 0
		while !Task.isCancelled {
			status = connectedBefore ? .reconnecting : .connecting
			do {
				let socket = try await connector()
				self.socket = socket
				// Ask for the reply in progress, if any (stream resume).
				try await socket.send(Self.encode(["type": "cf_agent_stream_resume_request"]))
				try await withTaskCancellationHandler {
					while true {
						let text = try await socket.receive()
						attempt = 0
						handle(text)
					}
				} onCancel: {
					socket.close()
				}
			} catch {
				if Task.isCancelled { break }
				connectionError = error.localizedDescription
				if case SignInError.notSignedIn = error {
					errorText = error.localizedDescription
				}
			}
			dropSocket()
			attempt += 1
			try? await Task.sleep(for: retryDelay(attempt))
		}
		dropSocket()
	}

	private func dropSocket() {
		socket?.close()
		socket = nil
		for (_, call) in calls { call.resume(throwing: ChatError.notConnected) }
		calls = [:]
		if status == .connected { status = .reconnecting }
	}

	// MARK: - Actions

	/// Sends the draft. Allowed while a reply runs: the agent queues it.
	public func send() async {
		let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
		guard !text.isEmpty, socket != nil else { return }
		draft = ""
		errorText = nil
		let message = UIMessage.user(text)
		messages.append(message)
		await request(messages: messages, trigger: "submit-message", carrying: message.id)
	}

	/// Asks for a new answer to the last user message, replacing the reply after it.
	public func retry() async {
		guard !isBusy, let lastUser = messages.lastIndex(where: { $0.role == .user }) else { return }
		errorText = nil
		messages.removeSubrange((lastUser + 1)...)
		await request(messages: messages, trigger: "regenerate-message", carrying: nil)
	}

	/// Stops the reply in progress; queued messages keep their turns.
	public func stop() async {
		guard let id = activeRequestID ?? openRequests.first?.request else { return }
		try? await socket?.send(Self.encode(["type": "cf_agent_chat_request_cancel", "id": .string(id)]))
	}

	/// Withdraws a queued message; false once its turn has started.
	@discardableResult
	/// Answers a tool call waiting in `approval-requested`. Approving runs the tool and the agent continues
	/// the turn; denying tells the model the member said no.
	public func answerApproval(_ tool: UIPart.ToolPart, approved: Bool) async {
		var frame: JSONValue = [
			"type": "cf_agent_tool_approval", "toolCallId": .string(tool.toolCallId),
			"approved": .bool(approved), "autoContinue": true,
		]
		if let approvalId = tool.approval?["id"], approvalId != .null { frame["approvalId"] = approvalId }
		do {
			try await socket?.send(Self.encode(frame))
		} catch {
			errorText = error.localizedDescription
		}
	}

	public func cancelQueued(_ messageID: String) async throws -> Bool {
		guard try await call("cancelQueued", [.string(messageID)]) == .bool(true) else { return false }
		messages.removeAll { $0.id == messageID }
		queuedIDs.remove(messageID)
		// A withdrawn request never answers.
		openRequests.removeAll { $0.message == messageID }
		return true
	}

	/// Pages in the messages before the oldest one shown.
	public func loadOlder() async {
		guard hasOlder, !isLoadingOlder, let before = (older.first ?? recentWindow.first)?.id else {
			if messages.isEmpty { hasOlder = false }
			return
		}
		isLoadingOlder = true
		defer { isLoadingOlder = false }
		do {
			let page = try await call("getHistoryPage", [["before": .string(before), "limit": .number(Double(Self.pageSize))]])
			let decoded = try Self.decode([UIMessage].self, from: page["messages"] ?? [])
			let known = Set(shown.map(\.id))
			older = decoded.reversed().filter { !known.contains($0.id) } + older
			hasOlder = page["nextBefore"]?.string != nil
			Task { await loadTimes() }
		} catch {
			errorText = error.localizedDescription
		}
	}

	/// Calls one of the agent's callables.
	public func call(_ method: String, _ args: [JSONValue] = []) async throws -> JSONValue {
		guard let socket else { throw ChatError.notConnected }
		let id = UUID().uuidString.lowercased()
		let frame = Self.encode(["type": "rpc", "id": .string(id), "method": .string(method), "args": .array(args)])
		return try await withCheckedThrowingContinuation { continuation in
			calls[id] = continuation
			Task {
				do {
					try await socket.send(frame)
				} catch {
					calls.removeValue(forKey: id)?.resume(throwing: error)
				}
			}
		}
	}

	private func request(messages: [UIMessage], trigger: String, carrying messageID: String?) async {
		guard let socket else {
			errorText = ChatError.notConnected.localizedDescription
			return
		}
		let id = UUID().uuidString.lowercased()
		let body: JSONValue = ["messages": .array(messages.map(\.json)), "trigger": .string(trigger)]
		openRequests.append((id, messageID))
		do {
			try await socket.send(Self.encode([
				"type": "cf_agent_use_chat_request", "id": .string(id),
				"init": ["method": "POST", "body": .string(body.jsonString)],
			]))
		} catch {
			openRequests.removeAll { $0.request == id }
			errorText = error.localizedDescription
		}
	}

	private func loadSettings() async {
		guard let settings = try? await call("getSettings") else { return }
		voiceEnabled = settings["agent"]?["voiceEnabled"]?.bool ?? false
	}

	private func loadTimes() async {
		let ids = shown.map(\.id).filter { times[$0] == nil }
		guard !ids.isEmpty, let result = try? await call("getMessageTimes", [.array(ids.map { .string($0) })]).object else { return }
		for (id, value) in result {
			if let ms = value.number { times[id] = Date(timeIntervalSince1970: ms / 1000) }
		}
	}

	// MARK: - Frames

	/// Applies one frame from the agent. Frames it doesn't know are ignored, never fatal.
	public func handle(_ text: String) {
		guard let frame = JSONValue.parse(text), let type = frame["type"]?.string else { return }
		switch type {
		case "cf_agent_identity":
			status = .connected
			connectedBefore = true
			connectionError = nil
			Task { await loadSettings() }
		case "cf_agent_chat_messages":
			if let list = frame["messages"], let decoded = try? Self.decode([UIMessage].self, from: list) {
				messages = decoded
			}
			queuedIDs = Set(frame["queuedMessageIds"]?.array?.compactMap(\.string) ?? [])
			if !isBusy { Task { await loadTimes() } }
		case "cf_agent_use_chat_response":
			guard let id = frame["id"]?.string else { return }
			handleResponse(id: id, frame: frame)
		case "agent-tool-event":
			subAgents.apply(frame)
		case "cf_agent_message_updated":
			// The agent changed a stored message in place, such as a tool part after an approval.
			guard let raw = frame["message"], let updated = try? Self.decode(UIMessage.self, from: raw) else { return }
			if let index = messages.firstIndex(where: { $0.id == updated.id }) {
				messages[index] = updated
			} else {
				messages.append(updated)
			}
		case "cf_agent_stream_resuming":
			guard let id = frame["id"]?.string else { return }
			// The agent replays the stream from its first chunk.
			reducers[id] = MessageStreamReducer()
			activeRequestID = id
			Task { try? await socket?.send(Self.encode(["type": "cf_agent_stream_resume_ack", "id": .string(id)])) }
		case "cf_agent_stream_resume_none":
			// Nothing runs or waits: a request lost with an earlier socket will never answer.
			for id in [activeRequestID].compactMap(\.self) + openRequests.map(\.request) { finish(id) }
		case "rpc":
			guard let id = frame["id"]?.string, frame["done"]?.bool != false, let call = calls.removeValue(forKey: id) else { return }
			if frame["success"]?.bool == true {
				call.resume(returning: frame["result"] ?? .null)
			} else {
				call.resume(throwing: ChatError.call(frame["error"]?.string ?? "The agent refused the call."))
			}
		default:
			break
		}
	}

	private func handleResponse(id: String, frame: JSONValue) {
		let body = frame["body"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
		if frame["error"]?.bool == true {
			errorText = body.isEmpty ? "The reply failed." : body
			finish(id)
			return
		}
		if !body.isEmpty, let chunk = JSONValue.parse(body) {
			if frame["replay"]?.bool == true, frame["seq"]?.number == 0 { reducers[id] = MessageStreamReducer() }
			var reducer = reducers[id] ?? MessageStreamReducer()
			// A continuation turn extends the last assistant message rather than starting a new one.
			if frame["continuation"]?.bool == true, reducer.message.parts.isEmpty,
				let last = messages.last(where: { $0.role == .assistant })
			{
				reducer = MessageStreamReducer(continuing: last)
			}
			reducer.apply(chunk)
			reducers[id] = reducer
			activeRequestID = id
			streaming = reducer.message
			if let error = reducer.errorText { errorText = error }
		}
		if frame["done"]?.bool == true { finish(id) }
	}

	/// A request ended: its reply stays in the thread until the agent sends the stored one.
	private func finish(_ id: String) {
		if let reply = reducers.removeValue(forKey: id)?.message, !reply.parts.isEmpty {
			if let index = messages.firstIndex(where: { $0.id == reply.id }) {
				messages[index] = reply
			} else {
				messages.insert(reply, at: messages.firstIndex { queuedIDs.contains($0.id) } ?? messages.endIndex)
			}
		}
		if activeRequestID == id {
			activeRequestID = nil
			streaming = nil
		}
		openRequests.removeAll { $0.request == id }
		if !isBusy { Task { await loadTimes() } }
	}

	// MARK: - JSON

	static func encode(_ value: JSONValue) -> String {
		value.jsonString
	}

	static func decode<T: Decodable>(_ type: T.Type, from value: JSONValue) throws -> T {
		try JSONDecoder().decode(type, from: JSONEncoder().encode(value))
	}
}
