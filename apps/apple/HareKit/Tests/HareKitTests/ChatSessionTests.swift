import Foundation
import Testing

@testable import HareKit

/// An agent socket the test drives: it records what the session sends and delivers what the test pushes.
actor FakeSocket: ChatSocket {
	private(set) var sent: [JSONValue] = []
	private var inbox: [String] = []
	private var waiter: CheckedContinuation<String, any Error>?
	private var closed = false
	private var refusesSends = false
	private var silent = false

	/// Makes every later send throw, as a socket that just broke does.
	func refuseSends() { refusesSends = true }

	/// Stops answering pings, as a half-open connection does.
	func goSilent() { silent = true }

	func isAlive(timeout: Duration) async -> Bool { !silent }

	func send(_ text: String) async throws {
		if refusesSends { throw URLError(.networkConnectionLost) }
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

	func session(pingInterval: Duration = .seconds(30)) -> ChatSession {
		let agent = agent
		return ChatSession(
			agentID: "agent-1", connector: { await agent.connect() }, defaults: defaults,
			retryDelay: { _ in .milliseconds(1) }, pingInterval: pingInterval
		)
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

	/// Fails the session's next call of `method` with `error`.
	func refuse(_ socket: FakeSocket, _ method: String, error: String) async throws {
		await eventually { await !socket.sent("rpc").filter { $0["method"]?.string == method }.isEmpty }
		let call = try #require(await socket.sent("rpc").last { $0["method"]?.string == method })
		await socket.push(["type": "rpc", "id": call["id"] ?? .null, "success": false, "error": .string(error)])
	}

	/// One row of a `getMcpStatus` result.
	func mcpStatus(
		_ name: String, state: String, authUrl: String? = nil, error: String? = nil
	) -> JSONValue {
		[
			"name": .string(name), "url": .string("https://mcp.example.com/\(name)"),
			"state": .string(state), "authUrl": authUrl.map { JSONValue.string($0) } ?? .null,
			"error": error.map { JSONValue.string($0) } ?? .null,
		]
	}

	@Test func mcpNeedsActionMatchesTheDefinition() {
		func status(_ state: McpServerStatus.State) -> McpServerStatus {
			McpServerStatus(name: "pigeon", url: "https://pigeon.example.com/mcp", state: state)
		}
		#expect(status(.authenticating).needsAction)
		#expect(status(.failed).needsAction)
		#expect(status(.rejected).needsAction)
		#expect(!status(.ready).needsAction)
		#expect(!status(.connecting).needsAction)
		#expect(!status(.discovering).needsAction)
		#expect(!status(.connected).needsAction)
	}

	@Test func getMcpStatusLoadsOnConnectAndResume() async throws {
		let session = session()
		let (socket, task) = try await connected(session)
		let first = try await answer(socket, "getMcpStatus", with: [
			mcpStatus("secure", state: "authenticating", authUrl: "https://login.example.com/auth")
		])
		#expect(first["args"] == [])
		await eventually { session.mcpServers.count == 1 }
		let secure = try #require(session.mcpServers.first)
		#expect(secure.name == "secure")
		#expect(secure.url == "https://mcp.example.com/secure")
		#expect(secure.state == .authenticating)
		#expect(secure.authUrl == "https://login.example.com/auth")
		#expect(secure.error == nil)
		#expect(secure.needsAction)

		let (second, _) = try await reconnect(socket)
		let refreshed = try await answer(second, "getMcpStatus", with: [mcpStatus("secure", state: "ready")])
		#expect(refreshed["args"] == [])
		await eventually { session.mcpServers.first?.state == .ready }
		#expect(session.mcpServers.first?.authUrl == nil)
		#expect(session.mcpServers.first?.needsAction == false)
		task.cancel()
	}

	@Test func mcpServerBroadcastsUpdateConnections() async throws {
		let session = session()
		let (socket, task) = try await connected(session)
		_ = try await answer(socket, "getMcpStatus", with: [
			mcpStatus("secure", state: "authenticating", authUrl: "https://login.example.com/auth"),
			mcpStatus("broken", state: "connecting"),
			mcpStatus("refused", state: "rejected", error: "Hare refuses this server URL."),
		])
		await eventually { session.mcpServers.count == 3 }

		await socket.push([
			"type": "cf_agent_mcp_servers",
			"mcp": [
				"servers": [
					"secure": ["name": "secure", "state": "ready", "auth_url": .null, "error": .null],
					"broken": [
						"name": "broken", "state": "authenticating",
						"auth_url": "https://login.example.com/broken", "error": .null,
					],
					"refused": ["name": "refused", "state": "ready", "auth_url": .null, "error": .null],
					"new": ["name": "new", "state": "ready", "auth_url": .null, "error": .null],
				]
			],
		])
		await eventually { session.mcpServers.first { $0.name == "secure" }?.state == .ready }
		let secure = try #require(session.mcpServers.first { $0.name == "secure" })
		#expect(secure.needsAction == false)
		#expect(secure.authUrl == nil)
		let broken = try #require(session.mcpServers.first { $0.name == "broken" })
		#expect(broken.state == .authenticating)
		#expect(broken.authUrl == "https://login.example.com/broken")
		#expect(broken.needsAction)
		let refused = try #require(session.mcpServers.first { $0.name == "refused" })
		#expect(refused.state == .rejected)
		#expect(refused.needsAction)
		#expect(session.mcpServers.count == 3)
		task.cancel()
	}

	@Test func mcpStatusKeepsOnlyHTTPSAuthUrls() async throws {
		let session = session()
		let (socket, task) = try await connected(session)
		_ = try await answer(socket, "getMcpStatus", with: [
			mcpStatus("good", state: "authenticating", authUrl: "https://login.example.com/auth"),
			mcpStatus("insecure", state: "authenticating", authUrl: "http://login.example.com/auth"),
			mcpStatus("scripted", state: "authenticating", authUrl: "javascript:alert(1)"),
		])
		await eventually { session.mcpServers.count == 3 }
		#expect(session.mcpServers.first { $0.name == "good" }?.authUrl == "https://login.example.com/auth")
		#expect(session.mcpServers.first { $0.name == "insecure" }?.authUrl == nil)
		#expect(session.mcpServers.first { $0.name == "scripted" }?.authUrl == nil)

		await socket.push([
			"type": "cf_agent_mcp_servers",
			"mcp": [
				"servers": [
					"good": [
						"state": "authenticating", "auth_url": "https://login.example.com/auth2", "error": .null,
					],
					"insecure": [
						"state": "authenticating", "auth_url": "http://login.example.com/auth2", "error": .null,
					],
					"scripted": [
						"state": "authenticating", "auth_url": "javascript:alert(2)", "error": .null,
					],
				]
			],
		])
		await eventually { session.mcpServers.first { $0.name == "good" }?.authUrl == "https://login.example.com/auth2" }
		#expect(session.mcpServers.first { $0.name == "insecure" }?.authUrl == nil)
		#expect(session.mcpServers.first { $0.name == "scripted" }?.authUrl == nil)
		task.cancel()
	}

	@Test func connectMcpServerAsksTheAgentAndUpdatesItsRow() async throws {
		let session = session()
		let (socket, task) = try await connected(session)
		_ = try await answer(socket, "getMcpStatus", with: [
			mcpStatus("broken", state: "failed", error: "Could not reach it.")
		])
		await eventually { session.mcpServers.count == 1 }

		async let connecting: Void = session.connectMcpServer(name: "broken")
		let call = try await answer(
			socket, "connectMcpServer",
			with: mcpStatus("broken", state: "authenticating", authUrl: "https://login.example.com/broken")
		)
		try await connecting
		#expect(call["args"] == [.string("broken")])
		let broken = try #require(session.mcpServers.first)
		#expect(broken.state == .authenticating)
		#expect(broken.authUrl == "https://login.example.com/broken")
		#expect(broken.needsAction)
		#expect(session.notice == nil)
		task.cancel()
	}

	@Test func aFailedMcpConnectionThrowsAndLeavesTheThreadAlone() async throws {
		let session = session()
		let (socket, task) = try await connected(session)
		_ = try await answer(socket, "getMcpStatus", with: [mcpStatus("github", state: "ready")])
		await eventually { session.mcpServers.count == 1 }

		let connecting = Task { try await session.connectMcpServer(name: "github") }
		try await refuse(socket, "connectMcpServer", error: "The server did not answer.")
		await #expect(throws: ChatError.call("The server did not answer.")) { try await connecting.value }
		#expect(session.notice == nil)
		#expect(session.mcpServers.first?.state == .ready)
		task.cancel()
	}

	@Test func onlyServersNeedingTheMemberAreCounted() async throws {
		let session = session()
		let (socket, task) = try await connected(session)
		_ = try await answer(socket, "getMcpStatus", with: [
			mcpStatus("ready", state: "ready"), mcpStatus("connecting", state: "connecting"),
			mcpStatus("signIn", state: "authenticating"), mcpStatus("failed", state: "failed"),
			mcpStatus("refused", state: "rejected"),
		])
		await eventually { session.mcpServers.count == 5 }
		#expect(session.mcpServersNeedingAction.map(\.name) == ["signIn", "failed", "refused"])
		task.cancel()
	}

	@Test func mcpStateTextSaysWhyAServerIsNotUsable() {
		func text(_ state: McpServerStatus.State, _ error: String? = nil) -> String {
			McpServerStatus(name: "a", url: "https://a.example.com", state: state, error: error).stateText
		}
		#expect(text(.ready) == "Connected")
		#expect(text(.connecting) == "Connecting…")
		#expect(text(.authenticating) == "Needs sign-in. Its tools stay hidden until you connect.")
		#expect(text(.failed, "Timed out.") == "Failed: Timed out.")
		#expect(text(.failed, "") == "Failed to connect.")
		#expect(text(.rejected, "Use https.") == "Refused: Use https.")
		#expect(text(.rejected) == "Hare refuses this server URL.")
	}

	@Test func onlyHTTPSSignInURLsAreOffered() {
		func url(_ raw: String?) -> URL? {
			McpServerStatus(name: "a", url: "https://a.example.com", state: .authenticating, authUrl: raw).signInURL
		}
		#expect(url("https://login.example.com/auth")?.absoluteString == "https://login.example.com/auth")
		#expect(url("http://login.example.com/auth") == nil)
		#expect(url("javascript:alert(1)") == nil)
		#expect(url(nil) == nil)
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

		async let stopping: Void = session.stop()
		let call = try await answer(socket, "stopReply", with: true)
		await stopping
		#expect(call["args"] == [])
		#expect(await socket.sent("cf_agent_chat_request_cancel").isEmpty)
		task.cancel()
	}

	@Test func stopFallsBackToRawCancelWhenStopReplyRPCRefused() async throws {
		let session = session()
		let (socket, task) = try await connected(session)
		session.draft = "answer slowly"
		await session.send()
		let request = try #require(await socket.sent("cf_agent_use_chat_request").first?["id"])
		await socket.push(chunk(request.string!, ["type": "start", "messageId": "reply-1"]))
		await eventually { session.streaming != nil }

		async let stopping: Void = session.stop()
		try await refuse(socket, "stopReply", error: "Unknown method stopReply")
		await stopping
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

	@Test func aFailureBelongsToTheMessageItsTurnStoppedAt() async throws {
		let session = session()
		let (socket, task) = try await connected(session, thread: [UIMessage.user("hello", id: "u1").json])
		// No reply at all: the question carries the failure.
		await socket.push(["type": "cf_agent_use_chat_response", "id": "r1", "body": "Down.", "error": true, "done": true])
		await eventually { session.errorText == "Down." }
		#expect(session.failedMessageID == "u1")
		#expect(session.canRetry)

		await session.retry()
		#expect(session.failedMessageID == nil)
		let request = try #require(await socket.sent("cf_agent_use_chat_request").first?["id"]?.string)
		// A partial reply carries it, even once another message follows.
		for body: JSONValue in [
			["type": "start", "messageId": "a1"], ["type": "text-start", "id": "t"],
			["type": "text-delta", "id": "t", "delta": "Half"], ["type": "error", "errorText": "Cut off."],
		] { await socket.push(chunk(request, body)) }
		await socket.push(chunk(request, ["type": "finish"], done: true))
		await eventually { !session.isBusy }
		#expect(session.failedMessageID == "a1")
		await socket.push([
			"type": "cf_agent_chat_messages",
			"messages": .array(session.messages.map(\.json) + [UIMessage.user("next", id: "u2").json]),
		])
		await eventually { session.latestID == "u2" }
		#expect(session.failedMessageID == "a1")
		task.cancel()
	}

	@Test func aThreadWithNoQuestionCannotBeRetried() async throws {
		let session = session()
		let (_, task) = try await connected(session, thread: [reply("Welcome.")])
		#expect(!session.canRetry)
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

	@Test func textStillWaitingToShowSurvivesALostConnection() async throws {
		let session = session()
		let (first, task) = try await connected(session)
		session.readerIsAway = true
		let request = try await streamPartialReply(session, first)
		await first.push(chunk(request, ["type": "text-delta", "id": "t", "delta": " way"]))
		await first.push(chunk(request, ["type": "text-delta", "id": "t", "delta": " there"]))
		await first.drop()
		await eventually { await agent.sockets.count == 2 }
		#expect(session.shown.last?.text == "Half way there")
		task.cancel()
	}

	@Test func stopKeepsTheTextStillWaitingToShow() async throws {
		let session = session()
		let (socket, task) = try await connected(session)
		session.readerIsAway = true
		let request = try await streamPartialReply(session, socket)
		await socket.push(chunk(request, ["type": "text-delta", "id": "t", "delta": " way"]))
		async let stopping: Void = session.stop()
		_ = try await answer(socket, "stopReply", with: true)
		await stopping
		await socket.push(["type": "cf_agent_use_chat_response", "id": .string(request), "body": "", "done": true])
		await eventually { !session.isBusy }
		#expect(session.streaming == nil)
		#expect(session.messages.last?.text == "Half way")
		task.cancel()
	}

	/// Sends "hello" and streams the start of its reply, `reply-1`.
	func streamPartialReply(_ session: ChatSession, _ socket: FakeSocket) async throws -> String {
		session.draft = "hello"
		await session.send()
		let request = try #require(await socket.sent("cf_agent_use_chat_request").last?["id"]?.string)
		await socket.push(chunk(request, ["type": "start", "messageId": "reply-1"]))
		await socket.push(chunk(request, ["type": "text-start", "id": "t"]))
		await socket.push(chunk(request, ["type": "text-delta", "id": "t", "delta": "Half"]))
		await eventually { session.streaming?.text == "Half" }
		return request
	}

	func reply(_ text: String) -> JSONValue {
		["id": "reply-1", "role": "assistant", "parts": [["type": "text", "text": .string(text), "state": "done"]]]
	}

	/// Drops `socket` and waits for the next one's resume request.
	func reconnect(_ socket: FakeSocket) async throws -> (FakeSocket, JSONValue) {
		let count = await agent.sockets.count
		await socket.drop()
		await eventually { await agent.sockets.count == count + 1 }
		let next = try #require(await agent.latest)
		await eventually { await !next.sent("cf_agent_stream_resume_request").isEmpty }
		return (next, try #require(await next.sent("cf_agent_stream_resume_request").first))
	}

	@Test func aReplyFinishedWhileOfflineIsNotCutShort() async throws {
		let session = session()
		let (first, task) = try await connected(session)
		let request = try await streamPartialReply(session, first)
		let (second, resume) = try await reconnect(first)
		#expect(resume["requestIds"] == [.string(request)])
		// The partial reply stays up until the agent answers.
		#expect(session.shown.last?.text == "Half")

		let user = try #require(session.messages.first)
		await second.push(["type": "cf_agent_chat_messages", "messages": [user.json, reply("Half and the rest")]])
		await second.push(["type": "cf_agent_stream_resume_none"])
		await eventually { !session.isBusy }
		#expect(session.shown.map(\.text) == ["hello", "Half and the rest"])
		task.cancel()
	}

	@Test func aResumedReplyReplaysWithoutRepeatingItsText() async throws {
		let session = session()
		let (first, task) = try await connected(session)
		let request = try await streamPartialReply(session, first)
		let (second, _) = try await reconnect(first)

		await second.push(["type": "cf_agent_stream_resuming", "id": .string(request)])
		await second.push(chunk(request, ["type": "start", "messageId": "reply-1"]))
		await second.push(chunk(request, ["type": "text-start", "id": "t"]))
		await second.push(chunk(request, ["type": "text-delta", "id": "t", "delta": "Half"]))
		await second.push(chunk(request, ["type": "text-delta", "id": "t", "delta": " and the rest"], done: true))
		await eventually { !session.isBusy }
		#expect(session.shown.map(\.text) == ["hello", "Half and the rest"])
		task.cancel()
	}

	@Test func aTurnThatEndedWhileOfflineClosesWhenTheNextOneIsRunning() async throws {
		let session = session()
		let (first, task) = try await connected(session)
		_ = try await streamPartialReply(session, first)
		session.draft = "second"
		await session.send()
		let queued = try #require(await first.sent("cf_agent_use_chat_request").last?["id"]?.string)
		let (second, resume) = try await reconnect(first)
		#expect(resume["requestIds"]?.array?.count == 2)

		await second.push(["type": "cf_agent_stream_resuming", "id": .string(queued)])
		await second.push(chunk(queued, ["type": "start", "messageId": "reply-2"]))
		await second.push(chunk(queued, "", done: true))
		await eventually { !session.isBusy }
		#expect(session.shown.contains { $0.id == "reply-1" })
		task.cancel()
	}

	@Test func openingDuringAReplyLoadsTheThread() async throws {
		let session = session()
		let task = Task { await session.run() }
		await eventually { await agent.latest != nil }
		let socket = try #require(await agent.latest)
		await socket.push(["type": "cf_agent_identity", "name": "agent-1.user-1", "agent": "hare-chat"])
		await socket.push(["type": "cf_agent_stream_resuming", "id": "req-1"])
		let call = try await answer(socket, "getHistoryPage", with: [
			"messages": [UIMessage.user("b", id: "b").json, UIMessage.user("a", id: "a").json], "nextBefore": "a",
		])
		#expect(call["args"] == [["limit": 50]])
		await eventually { session.hasThread }
		#expect(session.shown.map(\.id) == ["a", "b"])
		#expect(session.hasOlder)
		task.cancel()
	}

	@Test func aMessageThatCannotBeSentReturnsToTheDraft() async throws {
		let session = session()
		let (socket, task) = try await connected(session)
		await socket.refuseSends()
		session.draft = "keep me"
		await session.send()
		#expect(session.draft == "keep me")
		#expect(session.messages.isEmpty)
		#expect(session.notice != nil)
		#expect(!session.isBusy)
		task.cancel()
	}

	@Test func aRetryThatCannotBeSentKeepsTheReply() async throws {
		let session = session()
		let (socket, task) = try await connected(session, thread: [UIMessage.user("hello", id: "u1").json, reply("Hi.")])
		await socket.refuseSends()
		await session.retry()
		#expect(session.messages.map(\.id) == ["u1", "reply-1"])
		task.cancel()
	}

	@Test func anApprovalReportsWhetherItWasSent() async throws {
		let session = session()
		let part = UIPart(["type": "tool-send", "toolCallId": "c1", "state": "approval-requested", "approval": ["id": "ap1"]])
		guard case .tool(let tool) = part else { Issue.record("not a tool part"); return }
		#expect(await !session.answerApproval(tool, approved: true))
		#expect(session.notice != nil)
		// A failed answer is not a failed reply.
		#expect(session.errorText == nil)

		let (socket, task) = try await connected(session)
		#expect(await session.answerApproval(tool, approved: true))
		#expect(await socket.sent("cf_agent_tool_approval").first?["approvalId"] == "ap1")
		task.cancel()
	}

	@Test func aSilentConnectionIsReplaced() async throws {
		let session = session(pingInterval: .milliseconds(10))
		let (socket, task) = try await connected(session)
		await socket.goSilent()
		await eventually { await agent.sockets.count == 2 }
		task.cancel()
	}

	@Test func aMalformedMessageDoesNotHideTheThread() async throws {
		let session = session()
		let (_, task) = try await connected(session, thread: [["id": 7], UIMessage.user("fine", id: "u1").json])
		#expect(session.messages.map(\.id) == ["u1"])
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

	@Test func aFailedHistoryPageIsReportedApartFromTheTurn() async throws {
		let session = session()
		let (socket, task) = try await connected(session, thread: [UIMessage.user("c", id: "c").json])

		async let loaded: Void = session.loadOlder()
		try await refuse(socket, "getHistoryPage", error: "History is unavailable.")
		await loaded
		#expect(session.historyError == "History is unavailable.")
		#expect(session.notice == nil)
		#expect(session.hasOlder)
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
		let chatURL = URLSessionChatSocket.url(
			baseURL: URL(string: "https://hare.example.com")!,
			token: ConnectToken(token: "t.o.k", agent: "hare-chat", name: "agent-1.user-1")
		)
		#expect(
			chatURL.absoluteString
				== "wss://hare.example.com/agents/hare-chat/agent-1.user-1?hare_token=t.o.k&hare_elicitation=1")

		let voiceURL = URLSessionChatSocket.url(
			baseURL: URL(string: "https://hare.example.com")!,
			token: ConnectToken(token: "t.o.k", agent: "hare-chat", name: "agent-1.user-1"),
			supportsElicitation: false
		)
		#expect(voiceURL.absoluteString == "wss://hare.example.com/agents/hare-chat/agent-1.user-1?hare_token=t.o.k")
	}

	@Test func stopReconcilesStuckBusyStateWhenServerHasNoActiveTurn() async throws {
		let session = session()
		let (socket, task) = try await connected(session)
		session.draft = "hello"
		await session.send()
		let request = try #require(await socket.sent("cf_agent_use_chat_request").first?["id"]?.string)
		await socket.push(chunk(request, ["type": "start", "messageId": "reply-1"]))
		await eventually { session.streaming != nil && session.isBusy }

		async let stopping: Void = session.stop()
		_ = try await answer(socket, "stopReply", with: false)
		await stopping
		#expect(session.streaming == nil)
		#expect(!session.isBusy)
		task.cancel()
	}

	@Test func threadSyncClearsStuckSpinnerWhenReplyIsPersistedWithoutDone() async throws {
		let session = session()
		let (socket, task) = try await connected(session)
		session.draft = "hello"
		await session.send()
		let userMsg = try #require(session.messages.last)
		let reply: JSONValue = [
			"id": "reply-1",
			"role": "assistant",
			"parts": [["type": "text", "text": "Done.", "state": "done"]],
		]
		await socket.push(["type": "cf_agent_chat_messages", "messages": [userMsg.json, reply], "queuedMessageIds": []])
		await eventually { !session.isBusy }
		#expect(session.streaming == nil)
		#expect(session.messages.last?.id == "reply-1")
		task.cancel()
	}

	@Test func steerSendsMessageAndStopsActiveReplyWithoutCancellingSteeringRequest() async throws {
		let session = session()
		let (socket, task) = try await connected(session)
		session.draft = "first"
		await session.send()
		let firstRequest = try #require(await socket.sent("cf_agent_use_chat_request").first?["id"]?.string)
		await socket.push(chunk(firstRequest, ["type": "start", "messageId": "reply-1"]))
		await eventually { session.streaming != nil }

		session.draft = "actually, focus on tests"
		async let steering: Void = session.steer()
		let call = try await answer(socket, "stopReply", with: true)
		await steering
		#expect(call["args"] == [])
		#expect(await socket.sent("cf_agent_use_chat_request").count == 2)
		#expect(session.isBusy)

		await socket.push(chunk(firstRequest, "", done: true))
		await eventually { session.streaming == nil }
		#expect(session.isBusy, "steering request remains open after prior turn finishes")
		let secondRequest = try #require(await socket.sent("cf_agent_use_chat_request").last?["id"]?.string)
		await socket.push(chunk(secondRequest, "", done: true))
		await eventually { !session.isBusy }
		task.cancel()
	}

	@Test func steerQueuedStopsActiveTurnForQueuedMessage() async throws {
		let session = session()
		let (socket, task) = try await connected(session)
		session.draft = "first"
		await session.send()
		let firstRequest = try #require(await socket.sent("cf_agent_use_chat_request").first?["id"]?.string)
		await socket.push(chunk(firstRequest, ["type": "start", "messageId": "reply-1"]))
		await eventually { session.streaming != nil }

		session.draft = "queued steer"
		await session.send()
		let queued = try #require(session.messages.last)
		await socket.push(["type": "cf_agent_chat_messages", "messages": .array(session.messages.map(\.json)), "queuedMessageIds": [.string(queued.id)]])
		await eventually { session.queuedIDs == [queued.id] }

		async let steering: Void = session.steerQueued(queued.id)
		let call = try await answer(socket, "stopReply", with: true)
		await steering
		#expect(call["args"] == [])
		task.cancel()
	}

	@Test func sendIgnoresBlankDraftPreservesAttachmentsWithoutUploaderAndSteerQueuedIgnoresUnknownID() async throws {
		let session = session()
		let (socket, task) = try await connected(session)

		session.draft = "   \n\t  "
		await session.send()
		#expect(await socket.sent("cf_agent_use_chat_request").isEmpty)
		#expect(session.messages.isEmpty)

		await session.steerQueued("not-queued")
		#expect(await socket.sent("rpc").filter { $0["method"]?.string == "stopReply" }.isEmpty)

		try session.addPendingAttachment(filename: "note.txt", mediaType: "text/plain", data: Data("hi".utf8))
		await session.send()
		#expect(session.notice == AttachmentError.uploadUnavailable.localizedDescription)
		#expect(session.pendingAttachments.count == 1)
		#expect(await socket.sent("cf_agent_use_chat_request").isEmpty)
		task.cancel()
	}

	@Test func sendUploadsMultipleAttachmentsInParallelPreservingOrder() async throws {
		actor UploadBarrier {
			private var started: [String] = []
			private var waiters: [CheckedContinuation<Void, Never>] = []

			func enter(_ filename: String) async {
				started.append(filename)
				if started.count == 2 {
					waiters.forEach { $0.resume() }
					waiters.removeAll()
					return
				}
				await withCheckedContinuation { waiters.append($0) }
			}

			func count() -> Int { started.count }
		}

		let barrier = UploadBarrier()
		let agent = FakeAgent()
		let session = ChatSession(
			agentID: "agent-1",
			connector: { await agent.connect() },
			uploader: { filename, mediaType, data in
				await barrier.enter(filename)
				return UploadedFile(
					id: "file_\(filename)",
					filename: filename,
					mediaType: mediaType,
					size: data.count,
					url: "https://hare.test/files/\(filename)",
					workspacePath: "/workspace/uploads/\(filename)",
					createdAt: "2026-12-29T00:00:00.000Z"
				)
			},
			defaults: TestDefaults.make(),
			retryDelay: { _ in .milliseconds(1) }
		)
		let task = Task { await session.run() }
		await eventually { await agent.latest != nil }
		let socket = try #require(await agent.latest)
		await socket.push(["type": "cf_agent_chat_messages", "messages": []])
		await socket.push(["type": "cf_agent_identity", "name": "agent-1.user-1", "agent": "hare-chat"])
		await eventually { session.status == .connected }

		try session.addPendingAttachment(filename: "first.txt", mediaType: "text/plain", data: Data("one".utf8))
		try session.addPendingAttachment(filename: "second.txt", mediaType: "text/plain", data: Data("two".utf8))
		await session.send()

		#expect(await barrier.count() == 2)
		#expect(session.messages.last?.fileParts.map(\.filename) == ["first.txt", "second.txt"])
		task.cancel()
	}
}
