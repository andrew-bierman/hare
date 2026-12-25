import Foundation
import Testing

@testable import HareKit

/// hare-web and the agent over HTTP: a stored thread, and runs the test finishes.
private actor FakeThread {
	var messages: [JSONValue] = []
	private(set) var prompts: [String] = []
	private(set) var isDown = false
	private var pending: [CheckedContinuation<AgentRunResult, any Error>] = []

	func set(_ messages: [UIMessage]) { self.messages = messages.map(\.json) }
	func goDown() { isDown = true }

	func read() throws -> [JSONValue] {
		if isDown { throw URLError(.notConnectedToInternet) }
		return messages
	}

	func run(_ prompt: String) async throws -> AgentRunResult {
		prompts.append(prompt)
		return try await withCheckedThrowingContinuation { pending.append($0) }
	}

	func finish(status: String = "completed", storing messages: [UIMessage]) {
		set(messages)
		pending.removeFirst().resume(returning: AgentRunResult(status: status, text: ""))
	}

	func refuse(_ error: any Error) { pending.removeFirst().resume(throwing: error) }
}

private func reply(_ text: String, id: String = "a1") -> UIMessage {
	UIMessage(id: id, role: .assistant, parts: [["type": "text", "text": .string(text), "state": "done"]])
}

/// A `ChatSession` over `HTTPChatSocket`, as the Watch app runs it.
@MainActor
struct HTTPChatSocketTests {
	private let agent = FakeThread()

	private func connected() async -> (ChatSession, Task<Void, Never>) {
		let agent = agent
		let session = ChatSession(
			agentID: "agent-1",
			connector: {
				HTTPChatSocket(
					thread: { try await agent.read() }, run: { prompt, _ in try await agent.run(prompt) },
					interval: .milliseconds(5))
			},
			defaults: TestDefaults.make(), retryDelay: { _ in .milliseconds(1) })
		let task = Task { await session.run() }
		await eventually { session.status == .connected && session.hasThread }
		return (session, task)
	}

	@Test func theStoredThreadLoadsAndFollowsOtherDevices() async {
		await agent.set([.user("Hi", id: "u1")])
		let (session, task) = await connected()
		defer { task.cancel() }
		#expect(session.shown.map(\.id) == ["u1"])
		#expect(session.runState == .awaitingReply)

		await agent.set([.user("Hi", id: "u1"), reply("Hello")])
		await eventually { session.shown.count == 2 }
		#expect(session.runState == .idle)
	}

	@Test func aSentMessageRunsInTheThreadAndShowsItsReply() async {
		let (session, task) = await connected()
		defer { task.cancel() }
		session.draft = "What's next?"
		await session.send()
		await eventually { await agent.prompts == ["What's next?"] }
		// Polls that find nothing new must not drop the message just sent.
		try? await Task.sleep(for: .milliseconds(30))
		#expect(session.shown.map(\.text) == ["What's next?"])
		#expect(session.runState.isWorking)

		await agent.finish(storing: [.user("What's next?", id: "u1"), reply("Lunch.")])
		await eventually { !session.isBusy }
		#expect(session.shown.map(\.text) == ["What's next?", "Lunch."])
		#expect(session.runState == .idle)
	}

	@Test func aRefusedRunSaysWhy() async {
		let (session, task) = await connected()
		defer { task.cancel() }
		session.draft = "Hi"
		await session.send()
		await eventually { await agent.prompts.count == 1 }
		await agent.refuse(APIError.server(status: 402, error: "PAYMENT_REQUIRED", message: "Out of credits."))
		await eventually { !session.isBusy }
		#expect(session.runState == .failed("Out of credits."))
	}

	@Test func aRunThatDoesNotCompleteIsAFailure() async {
		let (session, task) = await connected()
		defer { task.cancel() }
		session.draft = "Hi"
		await session.send()
		await eventually { await agent.prompts.count == 1 }
		await agent.finish(status: "aborted", storing: [.user("Hi", id: "u1")])
		await eventually { !session.isBusy }
		#expect(session.runState == .failed("The run ended early (aborted)."))
	}

	@Test func losingTheNetworkIsReported() async {
		let (session, task) = await connected()
		defer { task.cancel() }
		await agent.goDown()
		await eventually { if case .unreachable = session.runState { true } else { false } }
	}

	@Test func whatNeedsASocketIsRefusedAndNothingIsLost() async {
		await agent.set([.user("Hi", id: "u1"), reply("Hello")])
		let (session, task) = await connected()
		defer { task.cancel() }
		await session.retry()
		#expect(session.shown.map(\.id) == ["u1", "a1"])
		#expect(session.notice == HTTPChatError.unsupported.localizedDescription)
		await #expect(throws: ChatError.self) { try await session.call("getMemory") }
	}
}
