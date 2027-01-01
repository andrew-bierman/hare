import Foundation
import Testing

@testable import HareKit

@MainActor
struct ChatParityTests {
	let agent = FakeAgent()
	let defaults = TestDefaults.make()

	func makeSession() -> ChatSession {
		let agent = agent
		return ChatSession(
			agentID: "agent-1", connector: { await agent.connect() }, defaults: defaults,
			retryDelay: { _ in .milliseconds(1) }
		)
	}

	func connected(_ session: ChatSession) async throws -> (FakeSocket, Task<Void, Never>) {
		let task = Task { await session.run() }
		await eventually { await agent.latest != nil }
		let socket = try #require(await agent.latest)
		await socket.push(["type": "cf_agent_chat_messages", "messages": []])
		await socket.push(["type": "cf_agent_identity", "name": "agent-1.user-1", "agent": "hare-chat"])
		await eventually { session.status == .connected }
		return (socket, task)
	}

	func answer(_ socket: FakeSocket, _ method: String, after count: Int = 0, with result: JSONValue) async throws -> JSONValue {
		await eventually { await socket.sent("rpc").filter { $0["method"]?.string == method }.count > count }
		let calls = await socket.sent("rpc").filter { $0["method"]?.string == method }
		let call = try #require(calls.dropFirst(count).first)
		await socket.push(["type": "rpc", "id": call["id"] ?? .null, "success": true, "done": true, "result": result])
		return call
	}

	// MARK: - Elicitation models & draft helpers

	@Test func decodesFormAndURLElicitationPromptsAndEnforcesHTTPS() throws {
		let formJSON: JSONValue = [
			"id": "e1",
			"server": "linear",
			"expiresAt": 1_900_000_000_000,
			"mode": "form",
			"message": "Pick project and priority",
			"fields": [
				["key": "title", "label": "Title", "required": true, "type": "text", "minLength": 2, "maxLength": 80, "default": "Fix"],
				["key": "email", "label": "Email", "required": false, "type": "text", "format": "email"],
				["key": "estimate", "label": "Estimate", "required": false, "type": "integer", "minimum": 1, "maximum": 13, "default": 3],
				["key": "score", "label": "Score", "required": false, "type": "number", "minimum": 0.5, "default": 1.5],
				["key": "urgent", "label": "Urgent", "required": true, "type": "boolean", "default": true],
				[
					"key": "team", "label": "Team", "required": true, "type": "select",
					"options": [["value": "eng", "label": "Engineering"], ["value": "ops", "label": "Ops"]],
					"default": "eng",
				],
				[
					"key": "labels", "label": "Labels", "required": false, "type": "multiselect",
					"options": [["value": "bug", "label": "Bug"], ["value": "ios", "label": "iOS"]],
					"minItems": 1, "maxItems": 2, "default": ["bug"],
				],
			],
		]
		let form = try ChatSession.decode(ElicitationPrompt.self, from: formJSON)
		#expect(form.id == "e1")
		#expect(form.server == "linear")
		#expect(form.httpsURL == nil)
		guard case .form(let message, let fields) = form.mode else {
			Issue.record("expected form mode")
			return
		}
		#expect(message == "Pick project and priority")
		#expect(fields.count == 7)

		let initial = ElicitationDraft.initial(for: fields)
		#expect(initial["title"] == .text("Fix"))
		#expect(initial["estimate"] == .text("3"))
		#expect(initial["score"] == .text("1.5"))
		#expect(initial["urgent"] == .bool(true))
		#expect(initial["team"] == .text("eng"))
		#expect(initial["labels"] == .selected(["bug"]))
		#expect(ElicitationDraft.validationError(fields: fields, draft: initial) == nil)

		let content = ElicitationDraft.content(fields: fields, draft: initial)
		#expect(content["title"] == .string("Fix"))
		#expect(content["email"] == nil) // omitted when empty & optional
		#expect(content["estimate"] == .number(3))
		#expect(content["score"] == .number(1.5))
		#expect(content["urgent"] == .bool(true))
		#expect(content["team"] == .string("eng"))
		#expect(content["labels"] == .array([.string("bug")]))

		// Validation catches missing required & invalid integer
		var bad = initial
		bad["estimate"] = .text("2.5")
		#expect(ElicitationDraft.validationError(fields: fields, draft: bad)?.contains("whole number") == true)
		bad["estimate"] = .text("3")
		bad["title"] = .text("")
		#expect(ElicitationDraft.validationError(fields: fields, draft: bad)?.contains("required") == true)

		let httpsPrompt = ElicitationPrompt(id: "u1", server: "github", expiresAt: 0, mode: .url(message: "Sign in", url: "https://github.com/login"))
		#expect(httpsPrompt.httpsURL?.absoluteString == "https://github.com/login")
		let httpPrompt = ElicitationPrompt(id: "u2", server: "github", expiresAt: 0, mode: .url(message: "Bad", url: "http://github.com/login"))
		#expect(httpPrompt.httpsURL == nil)
		let jsPrompt = ElicitationPrompt(id: "u3", server: "github", expiresAt: 0, mode: .url(message: "Bad", url: "javascript:alert(1)"))
		#expect(jsPrompt.httpsURL == nil)
	}

	// MARK: - ChatSession elicitations lifecycle

	@Test func elicitationsLoadOnConnectUpdateFromFramesAndAnswerViaRPC() async throws {
		let session = makeSession()
		let (socket, task) = try await connected(session)
		let promptJSON: JSONValue = [
			"id": "el-1",
			"server": "github",
			"expiresAt": 1_900_000_000_000,
			"mode": "url",
			"message": "Authorize repository access",
			"url": "https://github.com/login/device",
		]
		let initialCall = try await answer(socket, "getElicitations", with: [promptJSON])
		#expect(initialCall["args"] == [])
		await eventually { session.elicitations.count == 1 }
		#expect(session.elicitations.first?.id == "el-1")

		// Server broadcast replaces the pending list.
		let secondPrompt: JSONValue = [
			"id": "el-2",
			"server": "linear",
			"expiresAt": 1_900_000_000_000,
			"mode": "form",
			"message": "Enter issue key",
			"fields": [["key": "key", "label": "Key", "required": true, "type": "text"]],
		]
		await socket.push(["type": "hare_elicitations", "pending": [secondPrompt]])
		await eventually { session.elicitations.map(\.id) == ["el-2"] }

		async let answered: Void = session.answerElicitation(
			id: "el-2", action: .accept, content: ["key": .string("HARE-1")]
		)
		let call = try await answer(socket, "answerElicitation", with: .null)
		try await answered
		#expect(call["args"] == [.string("el-2"), ["action": "accept", "content": ["key": "HARE-1"]]])
		#expect(session.elicitations.isEmpty)
		task.cancel()
	}

	// MARK: - Paused code execution runs

	@Test func toolPartDetectsPausedRejectedErrorAndCompletedCodeRuns() {
		func tool(_ name: String, state: String = "output-available", output: JSONValue?) -> UIPart.ToolPart {
			UIPart.ToolPart(name: name, toolCallId: "t1", state: state, input: nil, output: output, errorText: nil)
		}

		let paused = tool("execute", output: ["status": "paused", "executionId": "exec-42"])
		#expect(paused.codeRun == CodeRunOutput(status: .paused, executionId: "exec-42"))
		#expect(paused.isPausedCodeRun)
		#expect(paused.effectiveState == "approval-requested")

		let rejected = tool("execute", output: ["status": "rejected", "executionId": "exec-42"])
		#expect(rejected.effectiveState == "output-denied")
		#expect(!rejected.isPausedCodeRun)

		let errored = tool("execute", output: ["status": "error", "executionId": "exec-42"])
		#expect(errored.effectiveState == "output-error")

		let completed = tool("execute", output: ["status": "completed", "executionId": "exec-42"])
		#expect(completed.effectiveState == "output-available")

		let otherTool = tool("web_search", output: ["status": "paused", "executionId": "exec-42"])
		#expect(otherTool.codeRun == nil)
		#expect(!otherTool.isPausedCodeRun)
		#expect(otherTool.effectiveState == "output-available")
	}

	@Test func pausedCodeExecutionRPCsLoadApproveRejectAndSurfaceRefusals() async throws {
		let session = makeSession()
		let (socket, task) = try await connected(session)

		async let pendingTask = session.pendingExecutions(executionId: "exec-9")
		let listCall = try await answer(socket, "pendingExecutions", with: [
			[
				"executionId": "exec-9",
				"seq": 2,
				"connector": "mcp",
				"method": "tool_abc_send_email",
				"args": ["to": "team@example.com"],
			],
		])
		#expect(listCall["args"] == [.string("exec-9")])
		let pending = try await pendingTask
		#expect(pending.count == 1)
		#expect(pending.first?.seq == 2)
		#expect(pending.first?.method == "tool_abc_send_email")
		#expect(pending.first?.args?["to"] == "team@example.com")

		// Approve passes executionId + seq and succeeds when status != error.
		async let approveTask: Void = session.approveExecution(executionId: "exec-9", seq: 2)
		let approveCall = try await answer(socket, "approveExecution", with: ["status": "completed", "executionId": "exec-9"])
		try await approveTask
		#expect(approveCall["args"] == [.string("exec-9"), .number(2)])

		// Refused decision resolves with status=error and must throw ChatError.call.
		let refusedTask = Task { try await session.approveExecution(executionId: "exec-9", seq: 1) }
		_ = try await answer(
			socket, "approveExecution", after: 1,
			with: ["status": "error", "executionId": "exec-9", "error": "Code execution is turned off for this agent."]
		)
		await #expect(throws: ChatError.call("Code execution is turned off for this agent.")) {
			try await refusedTask.value
		}

		// Reject passes executionId (and optional reason).
		async let rejectTask: Void = session.rejectExecution(executionId: "exec-9", reason: "Not now")
		let rejectCall = try await answer(socket, "rejectExecution", with: ["status": "rejected", "executionId": "exec-9"])
		try await rejectTask
		#expect(rejectCall["args"] == [.string("exec-9"), .string("Not now")])
		task.cancel()
	}

	@Test func validationErrorChecksBoundsAndOptionsAcrossFieldTypes() {
		let fields: [ElicitationField] = [
			ElicitationField(key: "title", label: "Title", required: true, kind: .text(format: nil, minLength: 3, maxLength: 5, defaultValue: nil)),
			ElicitationField(key: "score", label: "Score", required: false, kind: .number(minimum: 0.5, maximum: 2.5, defaultValue: nil)),
			ElicitationField(
				key: "team", label: "Team", required: true,
				kind: .select(options: [.init(value: "eng", label: "Engineering")], defaultValue: nil)),
			ElicitationField(
				key: "labels", label: "Labels", required: false,
				kind: .multiselect(
					options: [.init(value: "a", label: "A"), .init(value: "b", label: "B")],
					minItems: 1, maxItems: 1, defaultValue: nil)),
		]
		var draft: [String: ElicitationDraftValue] = [
			"title": .text("ab"),
			"team": .text("eng"),
		]
		#expect(ElicitationDraft.validationError(fields: fields, draft: draft) == "Title: must be at least 3 characters.")
		draft["title"] = .text("abcdef")
		#expect(ElicitationDraft.validationError(fields: fields, draft: draft) == "Title: must be at most 5 characters.")
		draft["title"] = .text("abc")

		draft["score"] = .text("nan")
		#expect(ElicitationDraft.validationError(fields: fields, draft: draft) == "Score: enter a valid number.")
		draft["score"] = .text("3.0")
		#expect(ElicitationDraft.validationError(fields: fields, draft: draft) == "Score: must be at most 2.5.")
		draft["score"] = .text("1.5")

		draft["team"] = .text("sales")
		#expect(ElicitationDraft.validationError(fields: fields, draft: draft) == "Team: choose one of the listed options.")
		draft["team"] = .text("eng")

		draft["labels"] = .selected(["a", "b"])
		#expect(ElicitationDraft.validationError(fields: fields, draft: draft) == "Labels: choose at most 1.")
		draft["labels"] = .selected(["a"])
		#expect(ElicitationDraft.validationError(fields: fields, draft: draft) == nil)
	}

	@Test func elicitationDirectJSONInitAndIndexedRunStoresPreserveParity() throws {
		let formJSON: JSONValue = [
			"id": "e-direct",
			"server": "linear",
			"expiresAt": 1_900_000_000_000,
			"mode": "form",
			"message": "Confirm settings",
			"fields": [
				["key": "title", "label": "Title", "required": true, "type": "text", "format": "uri", "minLength": 1, "maxLength": 20, "default": "https://a.test"],
				["key": "count", "label": "Count", "required": false, "type": "integer", "minimum": 1, "maximum": 5, "default": 2],
				["key": "tags", "label": "Tags", "required": false, "type": "multiselect", "options": [["value": "x", "label": "X"]], "minItems": 0, "maxItems": 1, "default": ["x"]],
			],
		]
		let decoded = try ChatSession.decode(ElicitationPrompt.self, from: formJSON)
		#expect(ElicitationPrompt(json: formJSON) == decoded)
		#expect(ElicitationPrompt(json: ["id": "bad", "server": "s", "expiresAt": 0, "mode": "unknown", "message": "m"]) == nil)
		#expect(ElicitationPrompt.parseFrame(["type": "hare_elicitations", "pending": [formJSON, ["id": "bad"]]]) == [decoded])

		var subRuns = SubAgentRuns()
		subRuns.apply(["parentToolCallId": "tc-1", "event": ["runId": "r1", "kind": "started", "agentType": "Researcher"]])
		subRuns.apply(["parentToolCallId": "tc-1", "event": ["runId": "r2", "kind": "started", "agentType": "Writer"]])
		subRuns.apply(["parentToolCallId": "tc-2", "event": ["runId": "r3", "kind": "started", "agentType": "Reviewer"]])
		#expect(subRuns.runs(forToolCall: "tc-1").map(\.id) == ["r1", "r2"])
		#expect(subRuns.runs(forToolCall: "tc-2").map(\.id) == ["r3"])
		#expect(subRuns.runs(forToolCall: "tc-missing").isEmpty)

		var asyncRuns = AsyncToolRuns()
		asyncRuns.apply(["event": ["handleId": "h1", "threadId": "t1", "toolCallId": "tc-a", "toolName": "scan", "status": "running", "startedAt": 100, "deadlineAt": 200]])
		asyncRuns.apply(["event": ["handleId": "h2", "threadId": "t1", "toolCallId": "tc-a", "toolName": "scan", "status": "running", "startedAt": 150, "deadlineAt": 250]])
		asyncRuns.apply(["event": ["handleId": "h1", "threadId": "t1", "toolCallId": "tc-a", "toolName": "scan", "status": "completed", "startedAt": 100, "deadlineAt": 200, "endedAt": 180]])
		#expect(asyncRuns.runs(forToolCall: "tc-a").map(\.handleId) == ["h2", "h1"])
		#expect(asyncRuns.runs(forToolCall: "tc-a").last?.status == .completed)
		#expect(asyncRuns.runs(forToolCall: "tc-none").isEmpty)
	}
}

@Test(arguments: [(true, "output-available"), (false, "output-denied")])
func demoSocketAnswersAToolApproval(approved: Bool, state: String) async throws {
	let socket = StubChatSocket(thread: StubHareClient.sampleThread)
	_ = try await socket.receive()
	_ = try await socket.receive()
	try await socket.send(#"{"type":"cf_agent_tool_approval","toolCallId":"call-2","approved":\#(approved)}"#)
	let frame = try #require(JSONValue.parse(try await socket.receive()))
	#expect(frame["type"] == "cf_agent_message_updated")
	#expect(frame["message"]?["parts"]?.array?.contains { $0["state"]?.string == state } == true)
}
