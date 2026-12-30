import Foundation

extension ChatSession {
	// MARK: - Turn Actions

	/// Sends the draft and any staged attachments. Allowed while a reply runs: the agent queues it.
	/// On upload or send failure, the draft and attachments stay staged for retry.
	public func send() async {
		await submitDraft(stoppingActiveTurn: false)
	}

	/// Sends the draft and any staged attachments while stopping the active reply so the agent pivots immediately.
	public func steer() async {
		await submitDraft(stoppingActiveTurn: true)
	}

	/// Stops the active reply so a message already queued behind it runs immediately.
	public func steerQueued(_ messageID: String) async {
		guard status == .connected, queuedIDs.contains(messageID) else { return }
		await stop()
	}

	private func submitDraft(stoppingActiveTurn: Bool) async {
		let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
		let staged = pendingAttachments
		guard (!text.isEmpty || !staged.isEmpty), status == .connected, !isUploadingAttachments else { return }
		errorText = nil
		notice = nil

		var uploadedFiles: [FileAttachment] = []
		if !staged.isEmpty {
			guard let uploader else {
				notice = AttachmentError.uploadUnavailable.localizedDescription
				return
			}
			isUploadingAttachments = true
			defer { isUploadingAttachments = false }
			do {
				uploadedFiles = try await withThrowingTaskGroup(of: (Int, FileAttachment).self) { group in
					for (index, item) in staged.enumerated() {
						group.addTask {
							let uploaded = try await uploader(item.filename, item.mediaType, item.data)
							return (index, uploaded.fileAttachment)
						}
					}
					var ordered = Array<FileAttachment?>(repeating: nil, count: staged.count)
					for try await (index, attachment) in group {
						ordered[index] = attachment
					}
					return ordered.compactMap { $0 }
				}
			} catch {
				notice = error.localizedDescription
				return
			}
		}

		let hadActiveTurn = isBusy
		draft = ""
		pendingAttachments = []
		let message = UIMessage.user(text, files: uploadedFiles)
		messages.append(message)
		guard let sentRequestID = await request(messages: messages, trigger: "submit-message", carrying: message.id) else {
			messages.removeAll { $0.id == message.id }
			if draft.isEmpty { draft = text }
			if pendingAttachments.isEmpty { pendingAttachments = staged }
			return
		}
		if stoppingActiveTurn, hadActiveTurn {
			await stopActiveTurn(priorTo: sentRequestID)
		}
	}

	/// Asks for a new answer to the last user message, replacing the reply after it.
	public func retry() async {
		guard status == .connected, !isBusy, let lastUser = messages.lastIndex(where: { $0.countsAsUserMessage }) else { return }
		errorText = nil
		notice = nil
		let replaced = Array(messages[(lastUser + 1)...])
		messages.removeSubrange((lastUser + 1)...)
		if await request(messages: messages, trigger: "regenerate-message", carrying: nil) == nil {
			messages += replaced
		}
	}

	/// Stops the reply in progress via the `stopReply` RPC so messages queued behind it keep their turns.
	/// Falls back to `cf_agent_chat_request_cancel` only when an older agent does not expose `stopReply`.
	public func stop() async {
		await stopActiveTurn(priorTo: nil)
	}

	private func stopActiveTurn(priorTo excludedRequestID: String?) async {
		guard isBusy else { return }
		do {
			let stopped = try await call("stopReply")
			if stopped == .bool(false) {
				reconcileStoppedTurn(excluding: excludedRequestID)
			}
		} catch ChatError.call {
			guard let id = activeRequestID ?? openRequests.first(where: { $0.request != excludedRequestID })?.request else {
				return
			}
			try? await socket?.send(Self.encode(["type": "cf_agent_chat_request_cancel", "id": .string(id)]))
		} catch {
			// Not connected or transport dropped while stopping; reconnect will reconcile state.
		}
	}

	private func reconcileStoppedTurn(excluding excludedRequestID: String?) {
		if let active = activeRequestID, active != excludedRequestID {
			finish(active)
		}
		if excludedRequestID == nil, queuedIDs.isEmpty {
			let stale = openRequests.map(\.request)
			for id in stale { finish(id) }
			streaming = nil
			activeRequestID = nil
		}
	}

	// MARK: - Elicitations, Code Execution, Async Tools & Approvals

	/// Loads MCP elicitation prompts currently waiting for an answer on this thread.
	public func refreshElicitations() async {
		guard let result = try? await call("getElicitations"), let rows = result.array else { return }
		elicitations = rows.compactMap { try? Self.decode(ElicitationPrompt.self, from: $0) }
	}

	/// Sends the member's answer to a pending MCP elicitation prompt (`answerElicitation` RPC).
	public func answerElicitation(
		id: String, action: ElicitationAction, content: [String: JSONValue]? = nil
	) async throws {
		let payload = ElicitationDraft.answerPayload(action: action, content: content)
		_ = try await call("answerElicitation", [.string(id), payload])
		elicitations.removeAll { $0.id == id }
	}

	/// Loads pending code execution actions awaiting approval (`pendingExecutions` RPC).
	public func pendingExecutions(executionId: String? = nil) async throws -> [PendingCodeAction] {
		let args: [JSONValue] = executionId.map { [.string($0)] } ?? []
		let result = try await call("pendingExecutions", args)
		guard let rows = result.array else { return [] }
		return rows.compactMap { try? Self.decode(PendingCodeAction.self, from: $0) }
	}

	/// Approves the paused code execution action at `seq` so the sandboxed run resumes (`approveExecution` RPC).
	public func approveExecution(executionId: String, seq: Int? = nil) async throws {
		var args: [JSONValue] = [.string(executionId)]
		if let seq { args.append(.number(Double(seq))) }
		let outcome = try await call("approveExecution", args)
		if let problem = CodeExecutionDecision.error(from: outcome) {
			throw ChatError.call(problem)
		}
	}

	/// Rejects the paused code execution action, ending the paused run (`rejectExecution` RPC).
	public func rejectExecution(executionId: String, reason: String? = nil) async throws {
		var args: [JSONValue] = [.string(executionId)]
		if let reason, !reason.isEmpty { args.append(.string(reason)) }
		let outcome = try await call("rejectExecution", args)
		if let problem = CodeExecutionDecision.error(from: outcome) {
			throw ChatError.call(problem)
		}
	}

	/// Cancels a running background tool (`cancelAsyncTool` RPC).
	public func cancelAsyncTool(handleId: String) async throws {
		_ = try await call("cancelAsyncTool", [.string(handleId)])
	}

	/// Stops a sub-agent run this instance started (`cancelTask` RPC, as the web chat's Stop).
	public func cancelTask(runId: String) async throws {
		_ = try await call("cancelTask", [.string(runId)])
	}

	/// Loads persisted background tool runs for this thread (`listAsyncTools` RPC).
	public func loadAsyncTools() async {
		guard let result = try? await call("listAsyncTools", [.number(50)]),
			let rows = result.array
		else { return }
		asyncTools.replaceAll(rows.compactMap { try? Self.decode(AsyncToolRun.self, from: $0) })
	}

	/// Answers a tool call waiting in `approval-requested`. Approving runs the tool and the agent continues
	/// the turn; denying tells the model the member said no. False when the answer could not be sent.
	public func answerApproval(_ tool: UIPart.ToolPart, approved: Bool) async -> Bool {
		var frame: JSONValue = [
			"type": "cf_agent_tool_approval", "toolCallId": .string(tool.toolCallId),
			"approved": .bool(approved), "autoContinue": true,
		]
		if let approvalId = tool.approval?["id"], approvalId != .null { frame["approvalId"] = approvalId }
		do {
			guard let socket else { throw ChatError.notConnected }
			try await socket.send(Self.encode(frame))
			notice = nil
			return true
		} catch {
			notice = error.localizedDescription
			return false
		}
	}

	// MARK: - MCP Servers

	/// Connects one of the definition's MCP servers for this member, or returns its sign-in URL while it
	/// awaits OAuth; the result also arrives as a `cf_agent_mcp_servers` broadcast on every open socket.
	public func connectMcpServer(name: String) async throws {
		try await callMcpControl("connectMcpServer", name: name)
	}

	/// Disconnects one of the definition's MCP servers without removing it from the definition.
	public func disconnectMcpServer(name: String) async throws {
		try await callMcpControl("disconnectMcpServer", name: name)
	}

	/// Refreshes tool discovery for one of the definition's MCP servers.
	public func refreshMcpTools(name: String) async throws {
		try await callMcpControl("refreshMcpTools", name: name)
	}

	/// Clears the active OAuth/session connection for an MCP server while keeping its definition.
	public func signOutMcpServer(name: String) async throws {
		try await callMcpControl("signOutMcpServer", name: name)
	}

	private func callMcpControl(_ method: String, name: String) async throws {
		let result = try await call(method, [.string(name)])
		let next = Self.sanitized(try Self.decode(McpServerStatus.self, from: result))
		if let index = mcpServers.firstIndex(where: { $0.name == next.name }) {
			mcpServers[index] = next
		} else {
			mcpServers.append(next)
		}
		persistCache()
	}

	/// Connects one of a sub-agent's MCP servers on that sub-agent's own instance, or returns its sign-in
	/// URL while it awaits OAuth. The sub-agent's row is updated in place and returned.
	@discardableResult
	public func connectSubAgentMcpServer(agentId: String, name: String) async throws -> McpServerStatus {
		let result = try await call("connectSubAgentMcpServer", [.string(agentId), .string(name)])
		let next = Self.sanitized(try Self.decode(McpServerStatus.self, from: result))
		if let agentIndex = subAgentMcpServers.firstIndex(where: { $0.agentId == agentId }) {
			let agent = subAgentMcpServers[agentIndex]
			var servers = agent.servers
			if let index = servers.firstIndex(where: { $0.name == next.name }) {
				servers[index] = next
			} else {
				servers.append(next)
			}
			subAgentMcpServers[agentIndex] = SubAgentMcpStatus(
				agentId: agent.agentId, agentName: agent.agentName, servers: servers
			)
		}
		return next
	}

	/// Rereads the definition's MCP servers, such as after its settings are saved: broadcasts only update
	/// servers already listed.
	public func refreshMcpServers() async {
		guard let result = try? await call("getMcpStatus"), let rows = result.array else { return }
		mcpServers = rows.compactMap { try? Self.decode(McpServerStatus.self, from: $0) }.map { Self.sanitized($0) }
		persistCache()
	}

	/// Rereads each sub-agent's MCP servers. Unlike this agent's servers, a sub-agent's sign-in completion
	/// is broadcast only to that sub-agent's sockets, so callers poll this while any server is unfinished.
	public func refreshSubAgentMcpServers() async {
		guard let result = try? await call("getSubAgentMcpStatus"), let rows = result.array else { return }
		subAgentMcpServers = rows.compactMap { try? Self.decode(SubAgentMcpStatus.self, from: $0) }
			.map { Self.sanitized($0) }
	}

	/// Polls sub-agent MCP server status with exponential backoff (5s -> 10s -> 20s -> 30s) until all finish or the task cancels.
	public func refreshSubAgentMcpServersWithBackoff() async {
		var delaySeconds: Int64 = 5
		while hasUnfinishedSubAgentMcpServers, !Task.isCancelled {
			guard (try? await Task.sleep(for: .seconds(delaySeconds))) != nil else { return }
			guard hasUnfinishedSubAgentMcpServers, !Task.isCancelled else { return }
			await refreshSubAgentMcpServers()
			delaySeconds = min(delaySeconds * 2, 30)
		}
	}

	// MARK: - Queue, History & Settings

	/// Withdraws a queued message; false once its turn has started.
	@discardableResult
	public func cancelQueued(_ messageID: String) async throws -> Bool {
		guard try await call("cancelQueued", [.string(messageID)]) == .bool(true) else { return false }
		messages.removeAll { $0.id == messageID }
		queuedIDs.remove(messageID)
		// A withdrawn request never answers.
		openRequests.removeAll { $0.message == messageID }
		persistCache()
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
			let decoded = try Self.decodeMessagesStrict(from: page["messages"] ?? [])
			let known = Set(shown.map(\.id))
			older = decoded.reversed().filter { !known.contains($0.id) } + older
			hasOlder = page["nextBefore"]?.string != nil
			historyError = nil
			Task { await loadTimes() }
		} catch {
			historyError = error.localizedDescription
		}
	}

	/// Loads the newest messages. The agent doesn't send the thread on connect while a reply streams, so
	/// opening the chat then would show only that reply.
	func loadThread() async {
		guard let page = try? await call("getHistoryPage", [["limit": .number(Double(Self.pageSize))]]),
			let list = page["messages"]?.array, !hasThread
		else { return }
		let recent = Array(Self.messages(from: list).reversed())
		let known = Set(recent.map(\.id))
		messages = recent + messages.filter { !known.contains($0.id) }
		hasThread = true
		hasOlder = page["nextBefore"]?.string != nil
		persistCache()
		await loadTimes()
	}

	func loadSettings() async {
		guard let settings = try? await call("getSettings") else { return }
		voiceEnabled = settings["agent"]?["voiceEnabled"]?.bool ?? false
		voiceInterruptOnSpeech = settings["agent"]?["voiceInterruptOnSpeech"]?.bool ?? false
		voiceMode = settings["agent"]?["voiceMode"]?.string ?? "pipeline"
		liveModel = settings["agent"]?["liveModel"]?.string
		let modelId = settings["agent"]?["model"]?.string
		if let models = settings["models"]?.array,
			let active = models.first(where: { $0["id"]?.string == modelId })
		{
			modelLabel = active["label"]?.string ?? modelId
			contextWindow = active["contextWindow"]?.number.map(Int.init)
		} else {
			modelLabel = modelId
		}
		compactAfterTokens = settings["agent"]?["compaction"]?["compactAfterTokens"]?.number.map(Int.init)
		persistCache()
	}

	func loadTimes() async {
		let ids = shown.map(\.id).filter { times[$0] == nil }
		guard !ids.isEmpty, let result = try? await call("getMessageTimes", [.array(ids.map { .string($0) })]).object else { return }
		for (id, value) in result {
			if let ms = value.number { times[id] = Date(timeIntervalSince1970: ms / 1000) }
		}
		persistCache()
	}

	// MARK: - Scheduled Tasks

	/// Lists the recurring prompts saved on this agent instance (`listScheduledTasks` RPC).
	public func listScheduledTasks() async throws -> [ScheduledTask] {
		let result = try await call("listScheduledTasks")
		guard let rows = result.array else {
			throw ChatError.call("The agent returned an invalid scheduled task list.")
		}
		return try rows.map { try Self.decode(ScheduledTask.self, from: $0) }
	}

	/// Creates a recurring prompt for this agent instance (`createScheduledTask` RPC).
	public func createScheduledTask(_ input: CreateScheduledTaskInput) async throws -> ScheduledTask {
		let result = try await call("createScheduledTask", [try Self.jsonArgument(input)])
		return try Self.decode(ScheduledTask.self, from: result)
	}

	/// Edits, pauses or resumes a scheduled task (`updateScheduledTask` RPC).
	public func updateScheduledTask(_ input: UpdateScheduledTaskInput) async throws -> ScheduledTask {
		let result = try await call("updateScheduledTask", [try Self.jsonArgument(input)])
		return try Self.decode(ScheduledTask.self, from: result)
	}

	/// Deletes a scheduled task (`deleteScheduledTask` RPC), returning true once the agent confirms it.
	@discardableResult
	public func deleteScheduledTask(id: String) async throws -> Bool {
		let result = try await call("deleteScheduledTask", [["id": .string(id)]])
		guard result["deleted"]?.bool == true else {
			throw ChatError.call("The agent did not confirm deleting the scheduled task.")
		}
		return true
	}

	// MARK: - RPC & Requests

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

	/// Starts a turn; returns its request id, or nil with a notice when it could not be sent.
	private func request(messages: [UIMessage], trigger: String, carrying messageID: String?) async -> String? {
		guard let socket else {
			notice = ChatError.notConnected.localizedDescription
			return nil
		}
		let id = UUID().uuidString.lowercased()
		let body: JSONValue = ["messages": .array(messages.map(\.json)), "trigger": .string(trigger)]
		openRequests.append((id, messageID))
		do {
			try await socket.send(Self.encode([
				"type": "cf_agent_use_chat_request", "id": .string(id),
				"init": ["method": "POST", "body": .string(body.jsonString)],
			]))
			return id
		} catch {
			openRequests.removeAll { $0.request == id }
			notice = error.localizedDescription
			return nil
		}
	}
}
