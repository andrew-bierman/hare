import Foundation

/// How the app reaches an agent's thread.
public enum ChatTransport: Sendable {
	/// The agent WebSocket: streamed replies and every frame in `docs/revamp/05-client-protocol.md`.
	case webSocket
	/// HTTP only: whole replies, by polling.
	case http

	/// watchOS refuses WebSockets to ordinary apps on a real watch, though the simulator allows them (Apple TN3135).
	public static var platformDefault: ChatTransport {
		#if os(watchOS)
			.http
		#else
			.webSocket
		#endif
	}
}

/// `POST /api/v1/orgs/{orgId}/agents/{agentId}/runs`: the turn's reply. The app reads the thread for the rest.
struct AgentRunResult: Decodable, Sendable {
	let status: String
	let text: String
}

public enum HTTPChatError: LocalizedError, Equatable {
	case unsupported
	case ended(String)

	public var errorDescription: String? {
		switch self {
		case .unsupported: "This isn't available here. Use Hare on iPhone, iPad, Mac or the web."
		case .ended(let status): "The run ended early (\(status))."
		}
	}
}

/// The agent socket's frames over HTTP, so `ChatSession` works unchanged where WebSockets are refused. It polls
/// the stored thread, and a sent message becomes one run in that same thread. Replies arrive whole, not streamed;
/// stopping, retrying, approvals and the callables need a real socket and are refused.
actor HTTPChatSocket: ChatSocket {
	typealias Thread = @Sendable () async throws -> [JSONValue]
	typealias Run = @Sendable (_ prompt: String, _ files: [FileAttachment], _ idempotencyKey: String) async throws -> AgentRunResult

	private let thread: Thread
	private let run: Run
	private let interval: Duration
	private var poller: Task<Void, Never>?
	private var runs: [String: Task<Void, Never>] = [:]
	private var inbox: [String] = []
	private var inboxHead = 0
	private var waiter: CheckedContinuation<String, any Error>?
	private var failure: (any Error)?
	/// The thread last delivered; an unchanged one isn't sent again, which would drop a message just sent.
	private var delivered: [JSONValue]?
	private var reads = 0
	private var newestRead = 0

	init(thread: @escaping Thread, run: @escaping Run, interval: Duration = .seconds(3)) {
		self.thread = thread
		self.run = run
		self.interval = interval
	}

	/// `GET /agents/{agent}/{name}/get-messages`, behind the same connect token as the socket.
	static func threadURL(baseURL: URL, token: ConnectToken) -> URL {
		var components = URLComponents(
			url: URLSessionChatSocket.url(baseURL: baseURL, token: token, supportsElicitation: false),
			resolvingAgainstBaseURL: false)!
		components.scheme = baseURL.scheme
		components.path += "/get-messages"
		return components.url!
	}

	// MARK: - ChatSocket

	func send(_ text: String) async throws {
		if let failure { throw failure }
		guard let frame = JSONValue.parse(text) else { return }
		switch frame["type"]?.string {
		case "cf_agent_stream_resume_request":
			// A run lost with an earlier socket can't be rejoined; its reply arrives with the thread.
			deliver(["type": "cf_agent_stream_resume_none"])
		case "cf_agent_use_chat_request":
			guard let id = frame["id"]?.string,
				let body = frame["init"]?["body"]?.string.flatMap(JSONValue.parse),
				body["trigger"] == "submit-message",
				let raw = body["messages"]?.array?.last,
				let message = try? ChatSession.decode(UIMessage.self, from: raw)
			else { throw HTTPChatError.unsupported }
			let prompt = message.text
			let files = message.fileParts
			guard !prompt.isEmpty || !files.isEmpty else { throw HTTPChatError.unsupported }
			runs[id] = Task { await perform(id: id, prompt: prompt, files: files) }
		case "rpc":
			deliver([
				"type": "rpc", "id": frame["id"] ?? .null, "success": false, "done": true,
				"error": .string(HTTPChatError.unsupported.localizedDescription),
			])
		default:
			throw HTTPChatError.unsupported
		}
	}

	func receive() async throws -> String {
		if poller == nil, failure == nil { poller = Task { await poll() } }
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
		if let failure { throw failure }
		return try await withCheckedThrowingContinuation { waiter = $0 }
	}

	nonisolated func close() {
		Task { await fail(URLError(.networkConnectionLost)) }
	}

	// MARK: - Requests

	private func poll() async {
		var identified = false
		while !Task.isCancelled {
			do {
				try await refresh()
				if !identified {
					identified = true
					deliver(["type": "cf_agent_identity"])
				}
			} catch {
				// A run in progress still has its own request open, so a missed poll doesn't end the connection.
				if runs.isEmpty { return fail(error) }
			}
			try? await Task.sleep(for: interval)
		}
	}

	private func refresh() async throws {
		reads += 1
		let read = reads
		let messages = try await thread()
		// Reads overlap when a run ends during a poll: an older one must not replace a newer thread.
		guard read > newestRead else { return }
		newestRead = read
		guard messages != delivered else { return }
		delivered = messages
		deliver(["type": "cf_agent_chat_messages", "messages": .array(messages)])
	}

	private func perform(id: String, prompt: String, files: [FileAttachment]) async {
		var problem: String?
		do {
			let result = try await run(prompt, files, id)
			if result.status != "completed" { problem = HTTPChatError.ended(result.status).localizedDescription }
		} catch {
			problem = error.localizedDescription
		}
		try? await refresh()
		runs[id] = nil
		deliver([
			"type": "cf_agent_use_chat_response", "id": .string(id), "body": .string(problem ?? ""), "done": true,
			"error": .bool(problem != nil),
		])
	}

	private func fail(_ error: any Error) {
		guard failure == nil else { return }
		failure = error
		poller?.cancel()
		// The agent finishes a run whose request goes away or not; either way its result has nowhere to go.
		for run in runs.values { run.cancel() }
		runs = [:]
		waiter?.resume(throwing: error)
		waiter = nil
	}

	private func deliver(_ frame: JSONValue) {
		guard failure == nil else { return }
		if let waiter {
			self.waiter = nil
			waiter.resume(returning: frame.jsonString)
		} else {
			inbox.append(frame.jsonString)
		}
	}
}
