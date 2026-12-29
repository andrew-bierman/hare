import Foundation
import Testing

@testable import HareKit

@MainActor
struct ScheduledTasksTests {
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

	func answer(_ socket: FakeSocket, _ method: String, with result: JSONValue) async throws -> JSONValue {
		await eventually { await !socket.sent("rpc").filter { $0["method"]?.string == method }.isEmpty }
		let call = try #require(await socket.sent("rpc").last { $0["method"]?.string == method })
		await socket.push(["type": "rpc", "id": call["id"] ?? .null, "success": true, "done": true, "result": result])
		return call
	}

	func refuse(_ socket: FakeSocket, _ method: String, error: String) async throws {
		await eventually { await !socket.sent("rpc").filter { $0["method"]?.string == method }.isEmpty }
		let call = try #require(await socket.sent("rpc").last { $0["method"]?.string == method })
		await socket.push(["type": "rpc", "id": call["id"] ?? .null, "success": false, "error": .string(error)])
	}

	func row(
		id: String,
		name: String = "Morning brief",
		timezone: JSONValue = .string("America/New_York"),
		enabled: Bool = true,
		nextRunAt: JSONValue = .number(1_700_000_000_000),
		lastRunAt: JSONValue = .null,
		lastError: JSONValue = .null,
		workflow: JSONValue? = nil
	) -> JSONValue {
		var value: JSONValue = [
			"id": .string(id),
			"name": .string(name),
			"prompt": .string("Summarize the inbox"),
			"schedule": .string("every day at 09:00"),
			"timezone": timezone,
			"enabled": .bool(enabled),
			"nextRunAt": nextRunAt,
			"lastRunAt": lastRunAt,
			"lastError": lastError,
		]
		if let workflow {
			value["workflow"] = workflow
		}
		return value
	}

	func json<T: Encodable>(_ value: T) throws -> JSONValue {
		try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(value))
	}

	// MARK: - Models

	@Test func decodesScheduledTaskRowsWithOptionalFields() throws {
		let full = try ChatSession.decode(
			ScheduledTask.self,
			from: row(
				id: "s1",
				nextRunAt: .number(1_700_000_000_000),
				lastRunAt: .number(1_699_000_000_000),
				workflow: .string("digest")
			)
		)
		#expect(full.id == "s1")
		#expect(full.name == "Morning brief")
		#expect(full.prompt == "Summarize the inbox")
		#expect(full.schedule == "every day at 09:00")
		#expect(full.timezone == "America/New_York")
		#expect(full.enabled)
		#expect(full.nextRunDate == Date(timeIntervalSince1970: 1_700_000_000))
		#expect(full.lastRunDate == Date(timeIntervalSince1970: 1_699_000_000))
		#expect(full.lastError == nil)
		#expect(full.workflow == "digest")
		#expect(full.runTarget == .workflow("digest"))

		let bare = try ChatSession.decode(
			ScheduledTask.self,
			from: row(
				id: "s2",
				timezone: .null,
				enabled: false,
				nextRunAt: .null,
				lastRunAt: .null,
				lastError: .string("Model unavailable.")
			)
		)
		#expect(bare.timezone == nil)
		#expect(!bare.enabled)
		#expect(bare.nextRunAt == nil)
		#expect(bare.nextRunDate == nil)
		#expect(bare.lastRunDate == nil)
		#expect(bare.lastError == "Model unavailable.")
		#expect(bare.workflow == nil)
		#expect(bare.runTarget == .chat)
	}

	@Test func pausingATaskClearsItsNextRunOptimistically() {
		let task = ScheduledTask(
			id: "s1",
			name: "Morning brief",
			prompt: "Summarize the inbox",
			schedule: "every day at 09:00",
			timezone: "UTC",
			enabled: true,
			nextRunAt: 1_700_000_000_000,
			lastRunAt: 1_699_000_000_000,
			lastError: "Old failure",
			workflow: "digest"
		)
		let paused = task.settingEnabled(false)
		#expect(!paused.enabled)
		#expect(paused.nextRunAt == nil)
		#expect(paused.nextRunDate == nil)
		#expect(paused.lastRunAt == task.lastRunAt)
		#expect(paused.lastError == "Old failure")
		#expect(paused.workflow == "digest")
		#expect(paused.name == task.name)
		#expect(paused.prompt == task.prompt)
		#expect(paused.schedule == task.schedule)
		#expect(paused.timezone == task.timezone)

		let resumed = paused.settingEnabled(true)
		#expect(resumed.enabled)
		#expect(resumed.nextRunAt == nil)
	}

	@Test func createInputOmitsMissingOptionalsAndEncodesWorkflow() throws {
		let chat = CreateScheduledTaskInput(
			name: "Morning brief",
			prompt: "Summarize the inbox",
			schedule: "every day at 09:00"
		)
		let chatJSON = try json(chat)
		#expect(
			chatJSON == [
				"name": "Morning brief",
				"prompt": "Summarize the inbox",
				"schedule": "every day at 09:00",
			]
		)
		#expect(chatJSON["timezone"] == nil)
		#expect(chatJSON["workflow"] == nil)

		let workflow = CreateScheduledTaskInput(
			name: "Digest",
			prompt: "Run it",
			schedule: "every 2 hours",
			timezone: "Europe/London",
			workflow: "digest"
		)
		let workflowJSON = try json(workflow)
		#expect(workflowJSON["timezone"] == "Europe/London")
		#expect(workflowJSON["workflow"] == "digest")
		#expect(try JSONDecoder().decode(CreateScheduledTaskInput.self, from: JSONEncoder().encode(workflow)) == workflow)
	}

	@Test func updateInputOnlyEncodesTheFieldsItSets() throws {
		let pause = UpdateScheduledTaskInput(id: "s1", enabled: false)
		let pauseJSON = try json(pause)
		#expect(pauseJSON == ["id": "s1", "enabled": false])
		#expect(pauseJSON["workflow"] == nil)
		#expect(pauseJSON["name"] == nil)
		#expect(pauseJSON["timezone"] == nil)

		let toChat = UpdateScheduledTaskInput(id: "s1", workflow: .chat)
		let chatJSON = try json(toChat)
		#expect(chatJSON["workflow"] == JSONValue.null)
		#expect(chatJSON["id"] == "s1")

		let toWorkflow = UpdateScheduledTaskInput(id: "s1", workflow: .workflow("digest"))
		let workflowJSON = try json(toWorkflow)
		#expect(workflowJSON["workflow"] == "digest")
	}

	@Test func updateInputRoundTripsOmittedAndNullWorkflow() throws {
		let unchanged = try JSONDecoder().decode(
			UpdateScheduledTaskInput.self,
			from: Data(#"{"id":"s1","name":"N"}"#.utf8)
		)
		#expect(unchanged.workflow == nil)
		#expect(unchanged.name == "N")
		#expect(unchanged.enabled == nil)

		let chat = try JSONDecoder().decode(
			UpdateScheduledTaskInput.self,
			from: Data(#"{"id":"s1","workflow":null}"#.utf8)
		)
		#expect(chat.workflow == .chat)

		let workflow = try JSONDecoder().decode(
			UpdateScheduledTaskInput.self,
			from: Data(#"{"id":"s1","workflow":"digest"}"#.utf8)
		)
		#expect(workflow.workflow == .workflow("digest"))

		let original = UpdateScheduledTaskInput(
			id: "s1",
			name: "N",
			prompt: "P",
			schedule: "every 1 hour",
			timezone: "UTC",
			workflow: .chat
		)
		let roundTripped = try JSONDecoder().decode(
			UpdateScheduledTaskInput.self,
			from: JSONEncoder().encode(original)
		)
		#expect(roundTripped == original)
	}

	@Test func workflowChangeMatchesTheWebForm() {
		#expect(UpdateScheduledTaskInput.workflowChange(chosen: .chat, saved: nil) == nil)
		#expect(UpdateScheduledTaskInput.workflowChange(chosen: .chat, saved: "digest") == .chat)
		#expect(
			UpdateScheduledTaskInput.workflowChange(chosen: .workflow("digest"), saved: "digest") == nil
		)
		#expect(
			UpdateScheduledTaskInput.workflowChange(chosen: .workflow("digest"), saved: nil)
				== .workflow("digest")
		)
		#expect(
			UpdateScheduledTaskInput.workflowChange(chosen: .workflow("digest"), saved: "other")
				== .workflow("digest")
		)
		#expect(ScheduledTaskRunTarget(workflow: nil) == .chat)
		#expect(ScheduledTaskRunTarget(workflow: "digest") == .workflow("digest"))
		#expect(ScheduledTaskRunTarget.chat.workflowName == nil)
		#expect(ScheduledTaskRunTarget.workflow("digest").workflowName == "digest")
	}

	// MARK: - RPCs

	@Test func listScheduledTasksDecodesRowsInServerOrder() async throws {
		let session = makeSession()
		let (socket, task) = try await connected(session)
		defer { task.cancel() }

		let listed = Task { try await session.listScheduledTasks() }
		let call = try await answer(
			socket,
			"listScheduledTasks",
			with: [
				row(id: "s1", nextRunAt: .number(1_700_000_000_000)),
				row(
					id: "s2",
					name: "Paused",
					enabled: false,
					nextRunAt: .null,
					lastError: .string("Schedule disabled: bad zone")
				),
			]
		)
		#expect(call["args"] == [])
		let tasks = try await listed.value
		#expect(tasks.map(\.id) == ["s1", "s2"])
		#expect(tasks[0].nextRunDate == Date(timeIntervalSince1970: 1_700_000_000))
		#expect(tasks[1].enabled == false)
		#expect(tasks[1].lastError == "Schedule disabled: bad zone")
	}

	@Test func listScheduledTasksReturnsAnEmptyList() async throws {
		let session = makeSession()
		let (socket, task) = try await connected(session)
		defer { task.cancel() }

		let listed = Task { try await session.listScheduledTasks() }
		_ = try await answer(socket, "listScheduledTasks", with: [])
		#expect(try await listed.value.isEmpty)
	}

	@Test func listScheduledTasksRejectsANonArrayResult() async throws {
		let session = makeSession()
		let (socket, task) = try await connected(session)
		defer { task.cancel() }

		let listed = Task { try await session.listScheduledTasks() }
		_ = try await answer(socket, "listScheduledTasks", with: ["tasks": []])
		await #expect(throws: ChatError.call("The agent returned an invalid scheduled task list.")) {
			try await listed.value
		}
	}

	@Test func createScheduledTaskSendsInputAndDecodesTheCreatedRow() async throws {
		let session = makeSession()
		let (socket, task) = try await connected(session)
		defer { task.cancel() }

		let created = Task {
			try await session.createScheduledTask(
				CreateScheduledTaskInput(
					name: "Morning brief",
					prompt: "Summarize the inbox",
					schedule: "every day at 09:00",
					timezone: "America/New_York",
					workflow: "digest"
				)
			)
		}
		let call = try await answer(
			socket,
			"createScheduledTask",
			with: row(id: "s1", workflow: .string("digest"))
		)
		#expect(
			call["args"] == [
				[
					"name": "Morning brief",
					"prompt": "Summarize the inbox",
					"schedule": "every day at 09:00",
					"timezone": "America/New_York",
					"workflow": "digest",
				]
			]
		)
		let saved = try await created.value
		#expect(saved.id == "s1")
		#expect(saved.workflow == "digest")
		#expect(saved.nextRunDate != nil)
	}

	@Test func createScheduledTaskForAChatTurnOmitsWorkflow() async throws {
		let session = makeSession()
		let (socket, task) = try await connected(session)
		defer { task.cancel() }

		let created = Task {
			try await session.createScheduledTask(
				CreateScheduledTaskInput(
					name: "Morning brief",
					prompt: "Summarize the inbox",
					schedule: "every day at 09:00"
				)
			)
		}
		let call = try await answer(socket, "createScheduledTask", with: row(id: "s1"))
		let sent = try #require(call["args"]?.array?.first)
		#expect(sent["name"] == "Morning brief")
		#expect(sent["timezone"] == nil)
		#expect(sent["workflow"] == nil)
		#expect(try await created.value.id == "s1")
	}

	@Test func updateScheduledTaskPauseSendsOnlyIDAndEnabled() async throws {
		let session = makeSession()
		let (socket, task) = try await connected(session)
		defer { task.cancel() }

		let updated = Task {
			try await session.updateScheduledTask(UpdateScheduledTaskInput(id: "s1", enabled: false))
		}
		let call = try await answer(
			socket,
			"updateScheduledTask",
			with: row(id: "s1", enabled: false, nextRunAt: .null)
		)
		let sent = try #require(call["args"]?.array?.first)
		#expect(sent == ["id": "s1", "enabled": false])
		#expect(sent["workflow"] == nil)
		let saved = try await updated.value
		#expect(!saved.enabled)
		#expect(saved.nextRunAt == nil)
	}

	@Test func updateScheduledTaskCanSwitchBackToAChatTurn() async throws {
		let session = makeSession()
		let (socket, task) = try await connected(session)
		defer { task.cancel() }

		let updated = Task {
			try await session.updateScheduledTask(
				UpdateScheduledTaskInput(id: "s1", workflow: .chat)
			)
		}
		let call = try await answer(socket, "updateScheduledTask", with: row(id: "s1"))
		let sent = try #require(call["args"]?.array?.first)
		#expect(sent["id"] == "s1")
		#expect(sent["workflow"] == JSONValue.null)
		#expect(try await updated.value.workflow == nil)
	}

	@Test func updateScheduledTaskCanSwitchToAWorkflow() async throws {
		let session = makeSession()
		let (socket, task) = try await connected(session)
		defer { task.cancel() }

		let updated = Task {
			try await session.updateScheduledTask(
				UpdateScheduledTaskInput(id: "s1", workflow: .workflow("digest"))
			)
		}
		let call = try await answer(
			socket,
			"updateScheduledTask",
			with: row(id: "s1", workflow: .string("digest"))
		)
		let sent = try #require(call["args"]?.array?.first)
		#expect(sent["workflow"] == "digest")
		#expect(try await updated.value.workflow == "digest")
	}

	@Test func deleteScheduledTaskSendsTheIDAndConfirmsDeletion() async throws {
		let session = makeSession()
		let (socket, task) = try await connected(session)
		defer { task.cancel() }

		let deleted = Task { try await session.deleteScheduledTask(id: "s1") }
		let call = try await answer(socket, "deleteScheduledTask", with: ["deleted": true])
		#expect(call["args"] == [["id": "s1"]])
		#expect(try await deleted.value)
	}

	@Test func deleteScheduledTaskRejectsAnUnconfirmedResult() async throws {
		let session = makeSession()
		let (socket, task) = try await connected(session)
		defer { task.cancel() }

		let deleted = Task { try await session.deleteScheduledTask(id: "s1") }
		_ = try await answer(socket, "deleteScheduledTask", with: ["deleted": false])
		await #expect(throws: ChatError.call("The agent did not confirm deleting the scheduled task.")) {
			try await deleted.value
		}
	}

	@Test func scheduleCallsSurfaceTheAgentsError() async throws {
		let session = makeSession()
		let (socket, task) = try await connected(session)
		defer { task.cancel() }

		let create = Task {
			try await session.createScheduledTask(
				CreateScheduledTaskInput(
					name: "Morning brief",
					prompt: "Summarize the inbox",
					schedule: "every day at 09:00"
				)
			)
		}
		try await refuse(
			socket,
			"createScheduledTask",
			error: "Only the organization owner can add scheduled tasks."
		)
		await #expect(throws: ChatError.call("Only the organization owner can add scheduled tasks.")) {
			try await create.value
		}

		let update = Task {
			try await session.updateScheduledTask(
				UpdateScheduledTaskInput(id: "missing", enabled: false)
			)
		}
		try await refuse(socket, "updateScheduledTask", error: "No such scheduled task.")
		await #expect(throws: ChatError.call("No such scheduled task.")) {
			try await update.value
		}

		let remove = Task { try await session.deleteScheduledTask(id: "missing") }
		try await refuse(
			socket,
			"deleteScheduledTask",
			error: "Only the organization owner can delete scheduled tasks."
		)
		await #expect(throws: ChatError.call("Only the organization owner can delete scheduled tasks.")) {
			try await remove.value
		}
	}

	@Test func scheduleCallsRequireAConnection() async {
		let session = makeSession()
		await #expect(throws: ChatError.notConnected) {
			try await session.listScheduledTasks()
		}
		await #expect(throws: ChatError.notConnected) {
			try await session.createScheduledTask(
				CreateScheduledTaskInput(
					name: "Morning brief",
					prompt: "Summarize the inbox",
					schedule: "every day at 09:00"
				)
			)
		}
		await #expect(throws: ChatError.notConnected) {
			try await session.updateScheduledTask(
				UpdateScheduledTaskInput(id: "s1", enabled: false)
			)
		}
		await #expect(throws: ChatError.notConnected) {
			try await session.deleteScheduledTask(id: "s1")
		}
	}

	@Test func scheduledTaskRunDatesConvertEpochMillisecondsAndNil() throws {
		let withDates = try ChatSession.decode(
			ScheduledTask.self,
			from: row(
				id: "s_dates",
				nextRunAt: .number(1_700_000_000_000),
				lastRunAt: .number(1_699_000_000_000)
			)
		)
		#expect(withDates.nextRunDate == Date(timeIntervalSince1970: 1_700_000_000))
		#expect(withDates.lastRunDate == Date(timeIntervalSince1970: 1_699_000_000))

		let withoutDates = try ChatSession.decode(
			ScheduledTask.self,
			from: row(id: "s_nil", nextRunAt: .null, lastRunAt: .null)
		)
		#expect(withoutDates.nextRunDate == nil)
		#expect(withoutDates.lastRunDate == nil)
	}
}
