import Foundation
import Testing

@testable import HareKit

/// An agent socket the test drives: it records what the session sends and delivers what the test pushes.
actor FakeSocket: ChatSocket {
	private(set) var sent: [JSONValue] = []
	private var inbox: [String] = []
	private var waiter: CheckedContinuation<String, any Error>?
	private var closed = false

	func send(_ text: String) async throws {
		sent.append(try #require(JSONValue.parse(text)))
	}

	func receive() async throws -> String {
		if !inbox.isEmpty { return inbox.removeFirst() }
		if closed { throw URLError(.networkConnectionLost) }
		return try await withCheckedThrowingContinuation { waiter = $0 }
	}

	nonisolated func close() {
		Task { await drop() }
	}

	func drop() {
		closed = true
		waiter?.resume(throwing: URLError(.networkConnectionLost))
		waiter = nil
	}

	func push(_ frame: JSONValue) {
		if let waiter {
			self.waiter = nil
			waiter.resume(returning: frame.jsonString)
		} else {
			inbox.append(frame.jsonString)
		}
	}

	func sent(_ type: String) -> [JSONValue] {
		sent.filter { $0["type"]?.string == type }
	}
}

/// Hands out a new fake socket per connect, counting connects (each one fetches a fresh connect token).
actor FakeAgent {
	private(set) var sockets: [FakeSocket] = []

	func connect() -> FakeSocket {
		let socket = FakeSocket()
		sockets.append(socket)
		return socket
	}

	var latest: FakeSocket? { sockets.last }
}

/// Waits for a condition the session reaches asynchronously.
@MainActor
func eventually(_ condition: @MainActor () async -> Bool, sourceLocation: SourceLocation = #_sourceLocation) async {
	for _ in 0..<400 {
		if await condition() { return }
		try? await Task.sleep(for: .milliseconds(5))
	}
	Issue.record("condition never held", sourceLocation: sourceLocation)
}

@MainActor
struct ChatSessionTests {
	let agent = FakeAgent()
	let defaults = TestDefaults.make()

	func session() -> ChatSession {
		let agent = agent
		return ChatSession(agentID: "agent-1", connector: { await agent.connect() }, defaults: defaults, retryDelay: { _ in .milliseconds(1) })
	}

	/// Starts the session and waits until it is connected with the given thread.
	func connected(_ session: ChatSession, thread: [JSONValue] = []) async throws -> (FakeSocket, Task<Void, Never>) {
		let task = Task { await session.run() }
		await eventually { await agent.latest != nil }
		let socket = try #require(await agent.latest)
		// The thread first, so `connected` means it has been applied.
		await socket.push(["type": "cf_agent_chat_messages", "messages": .array(thread)])
		await socket.push(["type": "cf_agent_identity", "name": "agent-1.user-1", "agent": "hare-chat"])
		await eventually { session.status == .connected }
		return (socket, task)
	}

	func chunk(_ request: String, _ body: JSONValue, done: Bool = false) -> JSONValue {
		["type": "cf_agent_use_chat_response", "id": .string(request), "body": .string(body.jsonString), "done": .bool(done)]
	}

	/// Answers the session's next call of `method` with `result`.
	func answer(_ socket: FakeSocket, _ method: String, with result: JSONValue) async throws -> JSONValue {
		await eventually { await !socket.sent("rpc").filter { $0["method"]?.string == method }.isEmpty }
		let call = try #require(await socket.sent("rpc").last { $0["method"]?.string == method })
		await socket.push(["type": "rpc", "id": call["id"] ?? .null, "success": true, "done": true, "result": result])
		return call
	}

	/// The call button shows only for an agent whose settings say voice is on; a disabled agent gets none.
	@Test(arguments: [false, true])
	func voiceFollowsTheAgentSettings(enabled: Bool) async throws {
		let session = session()
		let (socket, task) = try await connected(session)
		#expect(!session.voiceEnabled)
		_ = try await answer(socket, "getSettings", with: ["agent": ["id": "agent-1", "voiceEnabled": .bool(enabled)]])
		if enabled { await eventually { session.voiceEnabled } }
		try? await Task.sleep(for: .milliseconds(20))
		#expect(session.voiceEnabled == enabled)
		task.cancel()
	}

	@Test func connectingAsksForAStreamInProgress() async throws {
		let session = session()
		let (socket, task) = try await connected(session)
		#expect(await socket.sent.first == ["type": "cf_agent_stream_resume_request"])
		task.cancel()
	}

	@Test func sendWhileBusyQueuesAndAQueuedMessageCanBeCancelled() async throws {
		let session = session()
		let (socket, task) = try await connected(session)

		session.draft = "first"
		await session.send()
		#expect(session.draft.isEmpty)
		let first = try #require(await socket.sent("cf_agent_use_chat_request").first)
		let body = try #require(JSONValue.parse(first["init"]?["body"]?.string ?? ""))
		#expect(body["trigger"] == "submit-message")
		#expect(body["messages"]?.array?.last?["parts"] == [["type": "text", "text": "first"]])
		let request = try #require(first["id"]?.string)
		await socket.push(chunk(request, ["type": "start", "messageId": "reply-1"]))
		await eventually { session.streaming != nil }
		#expect(session.isBusy)

		// A second message goes out while the reply runs; the agent queues it.
		session.draft = "second"
		await session.send()
		await eventually { await socket.sent("cf_agent_use_chat_request").count == 2 }
		let queued = try #require(session.messages.last)
		let thread = session.messages.map(\.json)
		await socket.push(["type": "cf_agent_chat_messages", "messages": .array(thread), "queuedMessageIds": [.string(queued.id)]])
		await eventually { session.queuedIDs == [queued.id] }
		// The reply in progress is drawn ahead of the queued message.
		#expect(session.shown.map(\.id) == [session.messages[0].id, "reply-1", queued.id])

		async let cancelled = session.cancelQueued(queued.id)
		let call = try await answer(socket, "cancelQueued", with: true)
		#expect(call["args"] == [.string(queued.id)])
		#expect(try await cancelled)
		#expect(!session.messages.contains { $0.id == queued.id })

		await socket.push(chunk(request, "", done: true))
		await eventually { !session.isBusy }
		task.cancel()
	}

	@Test func stopCancelsTheReplyInProgress() async throws {
		let session = session()
		let (socket, task) = try await connected(session)
		session.draft = "answer slowly"
		await session.send()
		let request = try #require(await socket.sent("cf_agent_use_chat_request").first?["id"])
		await socket.push(chunk(request.string!, ["type": "start", "messageId": "reply-1"]))
		await eventually { session.streaming != nil }

		await session.stop()
		#expect(await socket.sent("cf_agent_chat_request_cancel") == [["type": "cf_agent_chat_request_cancel", "id": request]])
		task.cancel()
	}

	@Test func retryRegeneratesTheLastReply() async throws {
		let session = session()
		let thread: [JSONValue] = [
			UIMessage.user("hello", id: "u1").json,
			["id": "a1", "role": "assistant", "parts": [["type": "text", "text": "Hi.", "state": "done"]]],
		]
		let (socket, task) = try await connected(session, thread: thread)
		#expect(session.canRetry)

		await session.retry()
		let request = try #require(await socket.sent("cf_agent_use_chat_request").first)
		let body = try #require(JSONValue.parse(request["init"]?["body"]?.string ?? ""))
		#expect(body["trigger"] == "regenerate-message")
		#expect(body["messages"] == [thread[0]])
		#expect(session.messages.map(\.id) == ["u1"])
		task.cancel()
	}

	@Test func reconnectingFetchesANewTokenAndResumes() async throws {
		let session = session()
		let (first, task) = try await connected(session)
		await first.drop()
		await eventually { await agent.sockets.count == 2 }
		let second = try #require(await agent.latest)
		#expect(await second.sent.first == ["type": "cf_agent_stream_resume_request"])

		await second.push(["type": "cf_agent_stream_resuming", "id": "req-1"])
		await eventually { await !second.sent("cf_agent_stream_resume_ack").isEmpty }
		#expect(await second.sent("cf_agent_stream_resume_ack") == [["type": "cf_agent_stream_resume_ack", "id": "req-1"]])
		task.cancel()
	}

	@Test func aRequestLostWithTheSocketStopsBeingBusy() async throws {
		let session = session()
		let (first, task) = try await connected(session)
		session.draft = "hello"
		await session.send()
		#expect(session.isBusy)
		await first.drop()
		await eventually { await agent.sockets.count == 2 }
		await agent.latest?.push(["type": "cf_agent_stream_resume_none"])
		await eventually { !session.isBusy }
		task.cancel()
	}

	@Test func theHistoryPagerPrependsOlderMessages() async throws {
		let session = session()
		let (socket, task) = try await connected(session, thread: [UIMessage.user("c", id: "c").json, UIMessage.user("d", id: "d").json])

		async let loaded: Void = session.loadOlder()
		let call = try await answer(socket, "getHistoryPage", with: [
			"messages": [UIMessage.user("b", id: "b").json, UIMessage.user("a", id: "a").json], "nextBefore": nil,
		])
		await loaded
		#expect(call["args"] == [["before": "c", "limit": 50]])
		#expect(session.shown.map(\.id) == ["a", "b", "c", "d"])
		#expect(!session.hasOlder)
		task.cancel()
	}

	@Test func messageTimesComeFromTheAgent() async throws {
		let session = session()
		let (socket, task) = try await connected(session, thread: [UIMessage.user("c", id: "c").json])
		_ = try await answer(socket, "getMessageTimes", with: ["c": 1_800_000_000_000])
		await eventually { session.times["c"] != nil }
		#expect(session.times["c"] == Date(timeIntervalSince1970: 1_800_000_000))
		task.cancel()
	}

	@Test func theDraftIsKeptPerAgent() {
		session().draft = "half a thought"
		#expect(session().draft == "half a thought")
		#expect(ChatSession(agentID: "agent-2", connector: { throw CancellationError() }, defaults: defaults).draft.isEmpty)
	}

	@Test func theSocketURLCarriesTheConnectToken() {
		let url = URLSessionChatSocket.url(
			baseURL: URL(string: "https://hare.example.com")!,
			token: ConnectToken(token: "t.o.k", agent: "hare-chat", name: "agent-1.user-1")
		)
		#expect(url.absoluteString == "wss://hare.example.com/agents/hare-chat/agent-1.user-1?hare_token=t.o.k")
	}
}
