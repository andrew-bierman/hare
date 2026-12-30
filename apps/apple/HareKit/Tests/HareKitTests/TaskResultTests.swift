import Foundation
import Testing

@testable import HareKit

/// Task-result parsing (`metadata.source == "task"`), the running-runs query, and `cancelTask`.
@MainActor
struct TaskResultTests {
	private func taskMessage(
		id: String = "task-1", name: String? = "Research helper", status: String? = "completed",
		text: String = "Background task \"Research helper\" finished:\n\nFound 3 sources."
	) -> UIMessage {
		var metadata: [String: JSONValue] = ["source": .string("task")]
		if let name { metadata["name"] = .string(name) }
		if let status { metadata["status"] = .string(status) }
		return UIMessage(
			id: id, role: .user, metadata: .object(metadata),
			parts: [.object(["type": .string("text"), "text": .string(text)])])
	}

	@Test func parsesEachTaskStatus() throws {
		for (raw, outcome, failed) in [
			("completed", "finished", false), ("aborted", "stopped", false),
			("error", "failed", true), ("interrupted", "failed", true),
		] {
			let result = try #require(taskMessage(status: raw).taskResult)
			#expect(result.name == "Research helper")
			#expect(result.status.rawValue == raw)
			#expect(result.outcome == outcome)
			#expect(result.isFailed == failed)
			#expect(result.title == "Research helper \(outcome)")
		}
	}

	@Test func nonTaskMessagesHaveNoTaskResult() {
		#expect(UIMessage.user("hello", id: "u1").taskResult == nil)
		#expect(taskMessage(name: nil).taskResult == nil)
		#expect(taskMessage(status: nil).taskResult == nil)
		#expect(taskMessage(status: "pending").taskResult == nil)
		#expect(taskMessage(status: "completed").countsAsUserMessage == false)
		#expect(UIMessage.user("hello", id: "u2").countsAsUserMessage)
	}

	@Test func bodyDropsTheFirstParagraph() throws {
		let result = try #require(taskMessage().taskResult)
		#expect(result.body(from: "Background task finished:\n\nFound 3 sources.") == "Found 3 sources.")
		#expect(result.body(from: "First.\n\nSecond.\n\nThird.") == "Second.\n\nThird.")
		#expect(result.body(from: "Only one paragraph.") == "Only one paragraph.")
		#expect(result.body(from: "First.\n\n") == "First.\n\n")
	}

	@Test func runningRunsKeepStartOrderAndDropFinishedRuns() {
		var runs = SubAgentRuns()
		runs.apply([
			"type": "agent-tool-event", "parentToolCallId": "call-1",
			"event": ["kind": "started", "runId": "run-1", "agentType": "HareChat", "display": ["name": "First"]],
		])
		runs.apply([
			"type": "agent-tool-event", "parentToolCallId": "call-1",
			"event": ["kind": "started", "runId": "run-2", "agentType": "HareChat", "display": ["name": "Second"]],
		])
		#expect(runs.runningRuns.map(\.id) == ["run-1", "run-2"])
		runs.apply([
			"type": "agent-tool-event", "parentToolCallId": "call-1",
			"event": ["kind": "finished", "runId": "run-1", "summary": "Done."],
		])
		#expect(runs.runningRuns.map(\.id) == ["run-2"])
		#expect(runs.runs(forToolCall: "call-1").map(\.id) == ["run-1", "run-2"])
	}

	@Test func cancelTaskCallsTheAgentWithTheRunId() async throws {
		let agent = FakeAgent()
		let session = ChatSession(
			agentID: "agent-1", connector: { await agent.connect() }, defaults: TestDefaults.make(),
			retryDelay: { _ in .milliseconds(1) })
		let task = Task { await session.run() }
		await eventually { await agent.latest != nil }
		let socket = try #require(await agent.latest)
		await socket.push(["type": "cf_agent_chat_messages", "messages": .array([])])
		await socket.push(["type": "cf_agent_identity", "name": "agent-1.user-1", "agent": "hare-chat"])
		await eventually { session.status == .connected }

		async let cancelling: Void = session.cancelTask(runId: "run-42")
		await eventually { await !socket.sent("rpc").filter { $0["method"]?.string == "cancelTask" }.isEmpty }
		let call = try #require(await socket.sent("rpc").last { $0["method"]?.string == "cancelTask" })
		#expect(call["args"] == [.string("run-42")])
		await socket.push(["type": "rpc", "id": call["id"] ?? .null, "success": true, "done": true, "result": .null])
		try await cancelling
		task.cancel()
	}
}
