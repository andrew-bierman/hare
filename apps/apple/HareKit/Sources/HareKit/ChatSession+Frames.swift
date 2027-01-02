import Foundation

extension ChatSession {
	// MARK: - Frames

	/// Applies one frame from the agent. Frames it doesn't know are ignored, never fatal.
	public func handle(_ text: String) {
		guard let frame = JSONValue.parse(text), let type = frame["type"]?.string else { return }
		switch type {
		case "cf_agent_identity":
			status = .connected
			connectedBefore = true
			connectionError = nil
			notice = nil
			historyError = nil
			Task { await loadSettings() }
		case "cf_agent_chat_messages":
			if let list = frame["messages"]?.array {
				messages = Self.messages(from: list)
				hasThread = true
				persistCache()
			}
			queuedIDs = Set(frame["queuedMessageIds"]?.array?.compactMap(\.string) ?? [])
			reconcileAfterThreadSync()
			if !isBusy { Task { await loadTimes() } }
			Task { await loadAsyncTools() }
		case "cf_agent_use_chat_response":
			guard let id = frame["id"]?.string else { return }
			handleResponse(id: id, frame: frame)
		case "cf_agent_mcp_servers":
			applyMcpServers(frame["mcp"]?["servers"]?.object ?? [:])
			persistCache()
		case ElicitationPrompt.frameType:
			if let pending = ElicitationPrompt.parseFrame(frame) {
				elicitations = pending
			}
		case "agent-tool-event":
			subAgents.apply(frame)
		case "hare_async_tool_event":
			asyncTools.apply(frame)
		case "cf_agent_message_updated":
			// The agent changed a stored message in place, such as a tool part after an approval.
			guard let raw = frame["message"], let updated = UIMessage(json: raw) else { return }
			if let index = messages.firstIndex(where: { $0.id == updated.id }) {
				messages[index] = updated
			} else {
				messages.append(updated)
			}
			persistCache()
		case "cf_agent_stream_resuming":
			guard let id = frame["id"]?.string else { return }
			// Turns run one at a time, so an earlier one still marked active has ended.
			if let activeRequestID, activeRequestID != id { finish(activeRequestID) }
			if !hasThread { Task { await loadThread() } }
			showWaitingText()
			// The agent replays the stream from its first chunk.
			reducers[id] = MessageStreamReducer()
			if activeRequestID != id { activeRequestID = id }
			Task { try? await socket?.send(Self.encode(["type": "cf_agent_stream_resume_ack", "id": .string(id)])) }
		case "cf_agent_stream_resume_none":
			// Nothing runs or waits: a request lost with an earlier socket will never answer. One sent since
			// the resume request is not covered by this answer.
			let ended = probedRequests
			probedRequests = []
			for id in ended { finish(id) }
		case "rpc":
			guard let id = frame["id"]?.string, frame["done"]?.bool != false, let call = calls.removeValue(forKey: id) else { return }
			if frame["success"]?.bool == true {
				call.resume(returning: frame["result"] ?? .null)
			} else {
				call.resume(throwing: ChatError.call(frame["error"]?.string ?? "The agent refused the call."))
			}
		default:
			break
		}
	}

	/// Applies the Agents SDK's MCP state broadcast to servers already known from `getMcpStatus`. A
	/// rejected server is pair-local and never in the SDK's map, so its refused row stays put.
	private func applyMcpServers(_ servers: [String: JSONValue]) {
		mcpServers = mcpServers.map { current in
			guard current.state != .rejected, let server = servers[current.name],
				let state = server["state"]?.string.flatMap(McpServerStatus.State.init(rawValue:))
			else { return current }
			return McpServerStatus(
				name: current.name, url: current.url, state: state,
				authUrl: state == .authenticating ? Self.httpsURL(server["auth_url"]?.string) : nil,
				error: server["error"]?.string
			)
		}
	}

	/// The URL when it is https with a host, else nil: sign-in URLs come from the server's own metadata.
	private static func httpsURL(_ raw: String?) -> String? {
		guard let raw, let url = URL(string: raw), url.scheme?.lowercased() == "https",
			let host = url.host(), !host.isEmpty
		else { return nil }
		return raw
	}

	/// Drops any non-https sign-in URL before it reaches a view.
	static func sanitized(_ status: McpServerStatus) -> McpServerStatus {
		McpServerStatus(
			name: status.name, url: status.url, state: status.state,
			authUrl: httpsURL(status.authUrl), error: status.error
		)
	}

	/// Drops any non-https sign-in URL from every server a sub-agent reports.
	static func sanitized(_ status: SubAgentMcpStatus) -> SubAgentMcpStatus {
		SubAgentMcpStatus(
			agentId: status.agentId, agentName: status.agentName,
			servers: status.servers.map { Self.sanitized($0) }
		)
	}

	private static func trimmedChunkBody(_ raw: String?) -> String {
		guard let raw, !raw.isEmpty else { return "" }
		let utf8 = raw.utf8
		if let first = utf8.first, let last = utf8.last,
			first > 0x20 && first < 0x7F && last > 0x20 && last < 0x7F
		{
			return raw
		}
		return raw.trimmingCharacters(in: .whitespacesAndNewlines)
	}

	private func handleResponse(id: String, frame: JSONValue) {
		let body = Self.trimmedChunkBody(frame["body"]?.string)
		if frame["error"]?.bool == true {
			errorText = body.isEmpty ? "The reply failed." : body
			finish(id)
			failedID = latestID
			return
		}
		if !body.isEmpty, let chunk = JSONValue.parse(body) {
			if frame["replay"]?.bool == true, frame["seq"]?.number == 0 { reducers[id] = MessageStreamReducer() }
			var reducer = reducers[id] ?? MessageStreamReducer()
			// A continuation turn extends the last assistant message rather than starting a new one.
			if frame["continuation"]?.bool == true, reducer.message.parts.isEmpty,
				let last = messages.last(where: { $0.role == .assistant })
			{
				reducer = MessageStreamReducer(continuing: last)
			}
			reducer.apply(chunk)
			reducers[id] = reducer
			if activeRequestID != id { activeRequestID = id }
			// A replay starts the reply over, so a wait would leave it cut short on screen.
			show(
				reducer.message,
				mayWait: chunk["type"]?.string?.hasSuffix("-delta") == true && frame["replay"]?.bool != true)
			if let error = reducer.errorText { errorText = error }
		}
		if frame["done"]?.bool == true {
			let failed = reducers[id]?.errorText != nil
			finish(id)
			if failed { failedID = latestID }
		}
	}

	/// Shows the reply so far. Every update lays out the thread again and a model writes faster than that, so text
	/// that arrives soon after other text waits for the next update.
	private func show(_ reply: UIMessage, mayWait: Bool) {
		if mayWait, streamingUpdate != nil { return }
		streamingUpdate?.cancel()
		streamingUpdate = nil
		streaming = reply
		guard mayWait else { return }
		streamingUpdate = Task { [weak self] in
			guard let interval = self?.streamingInterval else { return }
			try? await Task.sleep(for: interval)
			guard let self, !Task.isCancelled else { return }
			streamingUpdate = nil
			if let activeReply, activeReply != streaming { show(activeReply, mayWait: true) }
		}
	}

	/// Shows at once the text that waits for the next update, if any.
	func showWaitingText() {
		guard let update = streamingUpdate else { return }
		update.cancel()
		streamingUpdate = nil
		if let activeReply, activeReply != streaming { streaming = activeReply }
	}

	/// The reply being written, with every chunk that has arrived.
	var activeReply: UIMessage? {
		activeRequestID.flatMap { reducers[$0]?.message }
	}

	/// A request ended: its reply stays in the thread until the agent sends the stored one. A reply cut off
	/// with an earlier socket (no reducer) may be partial, so it never replaces a stored one.
	func finish(_ id: String) {
		let complete = reducers.removeValue(forKey: id)?.message
		if let reply = complete ?? (activeRequestID == id ? streaming : nil), !reply.parts.isEmpty {
			if let index = messages.firstIndex(where: { $0.id == reply.id }) {
				if complete != nil { messages[index] = reply }
			} else {
				messages.insert(reply, at: messages.firstIndex { queuedIDs.contains($0.id) } ?? messages.endIndex)
			}
		}
		if activeRequestID == id {
			streamingUpdate?.cancel()
			streamingUpdate = nil
			activeRequestID = nil
			streaming = nil
		}
		openRequests.removeAll { $0.request == id }
		persistCache()
		if !isBusy { Task { await loadTimes() } }
	}

	/// Clears any completed or stale request state once `cf_agent_chat_messages` delivers the persisted thread.
	private func reconcileAfterThreadSync() {
		let hasStreaming = activeRequestID == nil && queuedIDs.isEmpty && streaming != nil
		guard !openRequests.isEmpty || hasStreaming else { return }
		let messageIDs = Set(messages.map(\.id))
		let lastID = messages.last?.id
		if !openRequests.isEmpty {
			let completed = openRequests.compactMap { entry -> String? in
				guard let messageID = entry.message,
					messageIDs.contains(messageID),
					!queuedIDs.contains(messageID),
					lastID != messageID,
					entry.request != activeRequestID || streaming == nil
				else { return nil }
				return entry.request
			}
			for id in completed {
				reducers.removeValue(forKey: id)
				openRequests.removeAll { $0.request == id }
			}
		}
		if hasStreaming, let streamingID = streaming?.id, messageIDs.contains(streamingID) {
			streaming = nil
		}
	}
}
