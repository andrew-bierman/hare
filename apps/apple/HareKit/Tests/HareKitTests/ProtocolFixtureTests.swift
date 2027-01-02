import Foundation
import Testing

@testable import HareKit

/// Replays the client protocol fixtures recorded from real HareChat turns
/// (`apps/agents/test/fixtures/protocol`, see `docs/revamp/05-client-protocol.md`).
struct ProtocolFixtureTests {
	static let directory = ContractTests.repoRoot.appending(path: "apps/agents/test/fixtures/protocol")
	static let scenarios = ["text", "tool-call", "reasoning", "error", "regenerate", "queue", "stop", "resume", "history", "voice", "approval", "sub-agent"]

	static func fixture(_ name: String) throws -> JSONValue {
		try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: directory.appending(path: "\(name).json")))
	}

	/// The frames the agent sent, in order.
	static func incoming(_ fixture: JSONValue) -> [JSONValue] {
		(fixture["frames"]?.array ?? []).filter { $0["dir"] == "in" }.compactMap { $0["frame"] }
	}

	@Test func everyScenarioIsRecorded() throws {
		let files = try FileManager.default.contentsOfDirectory(atPath: Self.directory.path())
		#expect(Set(files.filter { $0.hasSuffix(".json") }.map { String($0.dropLast(5)) }) == Set(Self.scenarios))
	}

	/// The Swift reducer builds the same `UIMessage` JSON the AI SDK's reducer built from the same frames.
	@Test(arguments: scenarios)
	func reducerMatchesTheAISDK(_ scenario: String) throws {
		let fixture = try Self.fixture(scenario)
		var reducers: [String: MessageStreamReducer] = [:]
		var order: [String] = []
		for frame in Self.incoming(fixture) where frame["type"] == "cf_agent_use_chat_response" && frame["error"] != true
			// `replies` are per request; a continuation extends the stored message (see the session test).
			&& frame["continuation"] != true
		{
			guard let id = frame["id"]?.string, let body = frame["body"]?.string, let chunk = JSONValue.parse(body) else { continue }
			if reducers[id] == nil { order.append(id) }
			reducers[id, default: MessageStreamReducer()].apply(chunk)
		}
		let expected = fixture["replies"]?.array ?? []
		#expect(order == expected.compactMap { $0["request"]?.string })
		for reply in expected {
			let request = try #require(reply["request"]?.string)
			#expect(reducers[request]?.message.json == reply["message"], "\(scenario) \(request)")
		}
	}

	/// Every part the agent sends in these turns has a native row; none falls back to raw JSON.
	@Test(arguments: scenarios)
	func everyRecordedPartIsKnown(_ scenario: String) throws {
		let fixture = try Self.fixture(scenario)
		var parts = (fixture["replies"]?.array ?? []).flatMap { $0["message"]?["parts"]?.array ?? [] }
		for frame in Self.incoming(fixture) {
			let lists = [frame["messages"], frame["result"]?["messages"]].compactMap { $0?.array }
			parts += lists.flatMap { $0 }.flatMap { $0["parts"]?.array ?? [] }
		}
		for part in parts {
			if case .unknown(let type, _) = UIPart(part) { Issue.record("\(scenario): unknown part \(type)") }
		}
	}

	@Test func anUnknownPartKeepsItsRawJSON() {
		let part: JSONValue = ["type": "future-widget", "spec": ["rows": 3]]
		#expect(UIPart(part) == .unknown(type: "future-widget", raw: part))
		#expect(UIPart(["type": "text"]) == .unknown(type: "text", raw: ["type": "text"]))
		#expect(UIPart(["type": "data-notice", "data": ["text": "Low credit"]]) == .data(name: "notice", data: ["text": "Low credit"]))
	}

	/// Feeding a recorded socket's frames to a session ends with the thread the agent last sent.
	@MainActor
	@Test(arguments: ["text", "tool-call", "reasoning", "regenerate", "queue", "stop", "resume", "approval", "sub-agent"])
	func aSessionEndsWithTheAgentsThread(_ scenario: String) throws {
		let fixture = try Self.fixture(scenario)
		let session = ChatSession(agentID: "fixture-\(scenario)", connector: { throw CancellationError() }, defaults: TestDefaults.make())
		let frames = Self.incoming(fixture)
		for frame in frames { session.handle(frame.jsonString) }
		let last = try #require(frames.last { $0["type"] == "cf_agent_chat_messages" }?["messages"])
		#expect(session.shown.map(\.json) == last.array)
		#expect(session.streaming == nil)
		#expect(session.errorText == nil)
	}

	/// The approval turn: the tool waits, the member approves, and the continuation completes the same message.
	@MainActor
	@Test func approvingAToolContinuesTheSameMessage() throws {
		let fixture = try Self.fixture("approval")
		let session = ChatSession(agentID: "fixture-approval-2", connector: { throw CancellationError() }, defaults: TestDefaults.make())
		let frames = Self.incoming(fixture)
		let waiting = try #require(frames.firstIndex { $0["type"] == "cf_agent_message_updated" })
		for frame in frames[..<waiting] { session.handle(frame.jsonString) }
		let tools = session.shown.flatMap(\.uiParts).compactMap { if case .tool(let t) = $0 { t } else { nil } }
		#expect(tools.contains { $0.needsApproval && $0.approval?["id"] != nil })
		for frame in frames[waiting...] { session.handle(frame.jsonString) }
		let assistants = session.shown.filter { $0.role == .assistant }
		#expect(assistants.count == 1)
		let done = assistants.flatMap(\.uiParts).compactMap { if case .tool(let t) = $0 { t } else { nil } }
		#expect(done.contains { $0.approved == true && $0.state == "output-available" })
	}

	/// A sub-agent run streams its own reply under the parent tool call and ends with its summary.
	@MainActor
	@Test func aSubAgentRunShowsProgressAndItsAnswer() throws {
		let session = ChatSession(agentID: "fixture-sub-agent-2", connector: { throw CancellationError() }, defaults: TestDefaults.make())
		let frames = Self.incoming(try Self.fixture("sub-agent"))
		let finished = try #require(frames.firstIndex { $0["event"]?["kind"] == "finished" })
		for frame in frames[..<finished] { session.handle(frame.jsonString) }
		let toolCallId = try #require(frames[finished]["parentToolCallId"]?.string)
		let running = try #require(session.subAgents.runs(forToolCall: toolCallId).first)
		#expect(running.status == .running)
		#expect(running.text == "Hello from Hare.")
		for frame in frames[finished...] { session.handle(frame.jsonString) }
		let done = try #require(session.subAgents.runs(forToolCall: toolCallId).first)
		#expect(done.status == .completed)
		#expect(done.summary == "Hello from Hare.")
	}

	@Test func agentProgressReadsLikeTheWebChat() {
		#expect(AgentProgress(["phase": "Searching", "message": "3 of 5", "fraction": 0.6]).text == "Searching · 3 of 5 · 60%")
		#expect(AgentProgress([:]).text == "Working…")
	}

	@MainActor
	@Test func anErrorFrameEndsTheTurnWithItsMessage() throws {
		let session = ChatSession(agentID: "fixture-error", connector: { throw CancellationError() }, defaults: TestDefaults.make())
		for frame in Self.incoming(try Self.fixture("error")) { session.handle(frame.jsonString) }
		#expect(session.errorText == "stub model failure")
		#expect(!session.isBusy)
		#expect(session.streaming == nil)
	}

	@MainActor
	@Test func aStreamShowsWhileItRuns() throws {
		let session = ChatSession(agentID: "fixture-stream", connector: { throw CancellationError() }, defaults: TestDefaults.make())
		let frames = Self.incoming(try Self.fixture("reasoning"))
		let firstText = try #require(frames.firstIndex { $0["body"]?.string?.contains("text-delta") == true })
		for frame in frames[...firstText] { session.handle(frame.jsonString) }
		let parts = try #require(session.streaming?.uiParts)
		#expect(parts == [.stepStart, .reasoning("Thinking it over.", streaming: false), .text("Hello ", streaming: true)])
	}

	@MainActor
	@Test func fastTextShowsInFewUpdatesAndLosesNothing() async throws {
		let (session, receive) = Self.startedReply()
		for number in 0..<100 { receive(["type": "text-delta", "id": "t", "delta": .string("\(number) ")]) }
		#expect(session.streaming?.text == "0 ", "Text right after an update waits")
		let all = (0..<100).map { "\($0) " }.joined()
		for _ in 0..<100 where session.streaming?.text != all { try await Task.sleep(for: .milliseconds(20)) }
		#expect(session.streaming?.text == all, "The text that waited shows without another chunk")
		receive(["type": "text-delta", "id": "t", "delta": "end"])
		receive(["type": "text-end", "id": "t"])
		#expect(session.streaming?.text == all + "end", "The end of the text doesn't wait")
	}

	@MainActor
	@Test func textThatWaitsShowsWhenTheReaderComesBack() {
		let (session, receive) = Self.startedReply()
		session.readerIsAway = true
		for word in ["one ", "two ", "three"] { receive(["type": "text-delta", "id": "t", "delta": .string(word)]) }
		#expect(session.streaming?.text == "one ")
		session.readerIsAway = false
		#expect(session.streaming?.text == "one two three")
	}

	@MainActor
	@Test func aReplyThatEndsKeepsTheTextThatWaited() {
		let (session, receive) = Self.startedReply()
		for word in ["one ", "two ", "three"] { receive(["type": "text-delta", "id": "t", "delta": .string(word)]) }
		session.handle(#"{"type":"cf_agent_use_chat_response","id":"r","body":"","done":true}"#)
		#expect(session.streaming == nil)
		#expect(session.messages.last?.text == "one two three")
	}

	/// A session whose reply has started its text, and a way to send it more chunks.
	@MainActor
	private static func startedReply() -> (ChatSession, (JSONValue) -> Void) {
		let session = ChatSession(agentID: "fast", connector: { throw CancellationError() }, defaults: TestDefaults.make())
		let receive = { (chunk: JSONValue) in
			session.handle(JSONValue.object([
				"type": "cf_agent_use_chat_response", "id": "r", "body": .string(chunk.jsonString), "done": false,
			]).jsonString)
		}
		receive(["type": "start", "messageId": "m"])
		receive(["type": "text-start", "id": "t"])
		return (session, receive)
	}
}

enum TestDefaults {
	static func make() -> UserDefaults {
		let name = "hare-tests-\(UUID().uuidString)"
		let defaults = UserDefaults(suiteName: name)!
		defaults.removePersistentDomain(forName: name)
		return defaults
	}
}
