import Foundation
import Testing

@testable import HareKit

struct TranscriptEntryTests {
	private func entries(_ text: String) -> [TranscriptEntry] {
		TranscriptEntry.entries(for: [UIMessage(id: "m", role: .assistant, parts: [["type": "text", "text": .string(text)]])])
	}

	@Test func textSplitsIntoParagraphsAndCode() {
		let blocks = entries("One\nstill one\n\nTwo\n```sh\nls\n\npwd\n```\nThree")
		#expect(blocks.map(\.text) == ["One\nstill one", "Two", "ls\n\npwd", "Three"])
		#expect(blocks.map(\.kind) == [.text, .text, .code, .text])
		#expect(blocks.map(\.startsMessage) == [true, false, false, false])
		#expect(Set(blocks.map(\.id)).count == 4)
	}

	@Test func longCodeIsCutToScreenfulsWithoutLosingLines() {
		let lines = (1...30).map { "line \($0)" }
		// Still streaming: the fence hasn't closed.
		let blocks = entries("```\n" + lines.joined(separator: "\n"))
		#expect(blocks.map { $0.text.split(separator: "\n").count } == [12, 12, 6])
		#expect(blocks.flatMap { $0.text.split(separator: "\n").map(String.init) } == lines)
	}

	@Test func everythingButStepsIsShown() {
		let blocks = TranscriptEntry.entries(for: [UIMessage(id: "m", role: .assistant, parts: [
			["type": "step-start"],
			["type": "reasoning", "text": "Hm"],
			["type": "tool-web_search", "toolCallId": "c", "state": "input-available"],
			["type": "data-notice", "data": ["message": "Budget reached"]],
			["type": "hologram", "x": 1],
		])])
		#expect(blocks.map(\.text) == [
			"Reasoning", "Using web search", "Budget reached",
			#"Unsupported content (hologram): {"type":"hologram","x":1}"#,
		])
	}

	@Test func emptyAndWhitespaceOnlyTextEmitsNoEntries() {
		#expect(entries("").isEmpty)
		#expect(entries("   \n\n\t  ").isEmpty)

		let tilde = entries("Intro\n~~~\nalpha\nbeta\n~~~\nOutro\n")
		#expect(tilde.map(\.text) == ["Intro", "alpha\nbeta", "Outro"])
		#expect(tilde.map(\.kind) == [.text, .code, .text])

		let summarized = TranscriptEntry.entries(for: [
			UIMessage(id: "\(ChatSession.summaryPrefix)1", role: .assistant, parts: [["type": "text", "text": "Recap"]]),
		])
		#expect(summarized.count == 2)
		#expect(summarized[0].text == "Earlier conversation, summarized")
		#expect(summarized[0].startsMessage)
		#expect(summarized[1].text == "Recap")
		#expect(!summarized[1].startsMessage)
	}

	@Test func uiMessageTextFilePartsAndToolTitleSkipIrrelevantParts() {
		let message = UIMessage(id: "m", role: .assistant, parts: [
			["type": "step-start"],
			["type": "text", "text": "First"],
			["type": "tool-web_search", "toolCallId": "c1", "state": "output-available", "output": ["ok": true]],
			["type": "file", "url": "https://hare.test/a.png", "mediaType": "image/png", "filename": "a.png"],
			["type": "file", "url": "https://hare.test/missing-type.bin"],
			["type": "text", "text": "Second"],
		])
		#expect(message.text == "First\n\nSecond")
		#expect(message.fileParts.map(\.filename) == ["a.png"])
		#expect(UIPart.toolTitle("tool_abc123_send_email") == "send email")
		#expect(UIPart.toolTitle("tool__double_underscore") == "tool  double underscore")
		#expect(UIPart.toolTitle("tool_abc-1_dash") == "tool abc-1 dash")
		#expect(UIPart.toolTitle("tool_abc") == "tool abc")
		#expect(UIPart.toolTitle("tool_a_") == "")
		#expect(UIPart.toolTitle("web_search") == "web search")
		#expect(UIPart.toolHeading("web_search") == "Web search")
		#expect(UIPart.toolHeading("tool_a_") == "tool_a_")
		#expect(UIPart.isConnectedAppTool("tool_a1_send_message"))
		#expect(!UIPart.isConnectedAppTool("web_search"))
	}

	@Test func uiMessageDirectJSONInitMatchesCodableParity() {
		let original = UIMessage(
			id: "m1",
			role: .assistant,
			metadata: ["model": "gpt-5"],
			parts: [["type": "text", "text": "Hello"]]
		)
		#expect(UIMessage(json: original.json) == original)

		let nullMeta = UIMessage(json: ["id": "m2", "role": "user", "metadata": .null, "parts": []])
		#expect(nullMeta == UIMessage(id: "m2", role: .user, metadata: nil, parts: []))

		#expect(UIMessage(json: ["id": "m3", "role": "unknown", "parts": []]) == nil)
		#expect(UIMessage(json: ["role": "user", "parts": []]) == nil)
		#expect(UIMessage(json: ["id": "m4", "role": "user"]) == nil)
		#expect(UIMessage(json: .string("not-an-object")) == nil)
	}
}

@MainActor
struct AgentRunStateTests {
	private func session(_ messages: [UIMessage]) -> ChatSession {
		let session = ChatSession(agentID: "a", connector: { throw CancellationError() }, defaults: TestDefaults.make())
		session.handle(#"{"type":"cf_agent_identity"}"#)
		session.handle(JSONValue.object([
			"type": "cf_agent_chat_messages", "messages": .array(messages.map(\.json)),
		]).jsonString)
		return session
	}

	private func stream(_ session: ChatSession, _ chunk: JSONValue, done: Bool = false) {
		session.handle(JSONValue.object([
			"type": "cf_agent_use_chat_response", "id": "r", "body": .string(chunk.jsonString), "done": .bool(done),
		]).jsonString)
	}

	@Test func itConnectsBeforeTheThreadArrives() {
		let session = ChatSession(agentID: "a", connector: { throw CancellationError() }, defaults: TestDefaults.make())
		#expect(session.runState == .connecting)
	}

	@Test func itFollowsAReply() {
		let session = session([.user("Hi", id: "u")])
		#expect(session.runState == .awaitingReply)
		stream(session, ["type": "start", "messageId": "m"])
		#expect(session.runState == .working("Thinking"))
		stream(session, ["type": "tool-input-available", "toolCallId": "c", "toolName": "web_search", "input": [:]])
		#expect(session.runState == .working("Using web search"))
		stream(session, ["type": "text-start", "id": "t"])
		stream(session, ["type": "text-delta", "id": "t", "delta": "Hello"])
		#expect(session.runState == .working("Replying"))
		stream(session, ["type": "text-end", "id": "t"], done: true)
		#expect(session.runState == .idle)
	}

	@Test func aPendingApprovalAsksForTheMember() {
		#expect(session(StubHareClient.sampleThread).runState == .needsApproval("send message"))
	}
}
