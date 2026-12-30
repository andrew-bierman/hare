import Foundation
import Observation
import Synchronization

public enum ChatError: LocalizedError, Equatable {
	case notConnected
	case call(String)

	public var errorDescription: String? {
		switch self {
		case .notConnected: "Not connected to the agent."
		case .call(let message): message
		}
	}
}

/// One member's thread with an agent over the agent WebSocket (`docs/revamp/05-client-protocol.md`): the
/// frames `useAgentChat` uses, plus the `rpc` callables for queued messages, history and message times.
/// Sending while a reply runs is allowed; the agent queues the message, and it can be withdrawn.
@MainActor
@Observable
public final class ChatSession {
	public enum Status: Equatable, Sendable {
		case connecting, connected, reconnecting
	}

	public private(set) var status: Status = .connecting
	/// The thread the agent sent (its verbatim window), plus messages sent since.
	public private(set) var messages: [UIMessage] = []
	/// Older messages paged in through `getHistoryPage`, oldest first.
	public private(set) var older: [UIMessage] = []
	/// Messages waiting behind the reply in progress.
	public private(set) var queuedIDs: Set<String> = []
	/// Sub-agent runs under this thread's tool calls (`agent-tool-event`), live while this socket is open.
	public private(set) var subAgents = SubAgentRuns()
	/// Background (async) tool runs under this thread's tool calls (`hare_async_tool_event`).
	public private(set) var asyncTools = AsyncToolRuns()
	/// The reply streaming now, as the chunks so far describe it.
	public private(set) var streaming: UIMessage?
	/// The last turn's error, until the next send or retry.
	public private(set) var errorText: String?
	/// The newest message when the turn behind `errorText` ended, which is where that turn stopped.
	private var failedID: String?
	/// A failure outside a turn (sending, answering an approval). Not a reason to retry the reply.
	public private(set) var notice: String?
	/// Why the last page of older messages didn't load, shown where they would appear.
	public private(set) var historyError: String?
	/// Why the socket is not connected yet, until the agent answers; shown instead of a bare spinner.
	public private(set) var connectionError: String?
	/// Whether the agent has sent the thread, so an empty one is really empty.
	public private(set) var hasThread = false
	public private(set) var hasOlder = true
	public private(set) var isLoadingOlder = false
	/// When each shown message was written.
	public private(set) var times: [String: Date] = [:]
	/// Whether the agent takes calls: voice on in its definition and for the org (`getSettings`).
	public private(set) var voiceEnabled = false
	/// Whether speaking over the agent interrupts its reply (`voice.live.vad.interruptOnSpeech`).
	/// Defaults to `false` so speaker bleed and ambient noise do not interrupt mid-reply.
	public private(set) var voiceInterruptOnSpeech = false
	/// Active voice call mode (`pipeline`, `live`, or `dual`) from `getSettings`.
	public private(set) var voiceMode = "pipeline"
	/// Live voice model id when `voiceMode` is `live` or `dual`, or nil in `pipeline` mode.
	public private(set) var liveModel: String?
	/// Active model label, context window capacity, and auto-compact threshold (`getSettings`).
	public private(set) var modelLabel: String?
	public private(set) var contextWindow: Int?
	public private(set) var compactAfterTokens: Int?
	/// This member's connection state to each MCP server in the definition (`getMcpStatus` and broadcasts).
	public private(set) var mcpServers: [McpServerStatus] = []
	/// The servers this member has to sign in to, retry or fix before the agent can use them.
	public var mcpServersNeedingAction: [McpServerStatus] { mcpServers.filter(\.needsAction) }
	/// Each sub-agent's MCP servers as its own instance sees them (`getSubAgentMcpStatus`). A sub-agent's
	/// sign-in is broadcast only to its own socket, so this list is refreshed rather than broadcast.
	public private(set) var subAgentMcpServers: [SubAgentMcpStatus] = []
	/// Every server needing the member, this agent's and each sub-agent's, for the toolbar count.
	public var mcpServersNeedingActionCount: Int {
		mcpServersNeedingAction.count + subAgentMcpServers.reduce(0) { $0 + $1.serversNeedingAction.count }
	}
	/// Whether any sub-agent server is still working toward a state a refresh could settle.
	public var hasUnfinishedSubAgentMcpServers: Bool {
		subAgentMcpServers.contains { agent in
			agent.servers.contains { $0.state != .ready && $0.state != .rejected }
		}
	}
	/// MCP server elicitation prompts waiting for this member's answer (`getElicitations` and `hare_elicitations`).
	public private(set) var elicitations: [ElicitationPrompt] = []
	/// Uploads one staged attachment for this agent thread before the chat message is sent.
	public typealias FileUploader = @Sendable (
		_ filename: String, _ mediaType: String, _ data: Data
	) async throws -> UploadedFile

	/// Files staged in the composer to upload and send with the next message.
	public private(set) var pendingAttachments: [PendingAttachment] = []
	/// True while staged attachments are being uploaded before sending the message.
	public private(set) var isUploadingAttachments = false
	/// The unsent message, kept per agent across launches.
	public var draft: String {
		didSet { defaults.set(draft, forKey: draftKey) }
	}

	/// Whether the composer has content (text or staged files) and is ready to send.
	public var canSendDraft: Bool {
		status == .connected && !isUploadingAttachments
			&& (!draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !pendingAttachments.isEmpty)
	}

	public static let pageSize = 50
	/// How often sub-agent MCP servers are reread while one is unfinished; their sign-in completes on their own socket.
	public nonisolated static let subAgentMcpRefreshInterval: Duration = .seconds(5)
	/// Id prefix of the summary message a compaction shows in place of older messages.
	public nonisolated static let summaryPrefix = "compaction_"

	private let agentID: String
	private let orgID: Org.ID?
	private let cache: any LocalCache
	private let connector: ChatConnector
	private let uploader: FileUploader?
	private let defaults: UserDefaults
	private let draftKey: String
	private let retryDelay: @Sendable (Int) -> Duration
	private let pingInterval: Duration
	private var socket: (any ChatSocket)?
	private var connectedBefore = false
	private var reducers: [String: MessageStreamReducer] = [:]
	private var activeRequestID: String?
	/// Requests sent and not yet done, in order, with the user message each carried.
	private var openRequests: [(request: String, message: String?)] = []
	/// The requests the last resume request asked about; `cf_agent_stream_resume_none` answers for these only.
	private var probedRequests: [String] = []
	private var calls: [String: CheckedContinuation<JSONValue, any Error>] = [:]

	public init(
		agentID: String, orgID: Org.ID? = nil, cache: any LocalCache = NoOpLocalCache(),
		connector: @escaping ChatConnector, uploader: FileUploader? = nil,
		defaults: UserDefaults = .standard,
		retryDelay: @escaping @Sendable (Int) -> Duration = { attempt in .seconds(min(1 << min(attempt, 4), 15)) },
		pingInterval: Duration = .seconds(30)
	) {
		self.agentID = agentID
		self.orgID = orgID
		self.cache = cache
		self.connector = connector
		self.uploader = uploader
		self.defaults = defaults
		self.retryDelay = retryDelay
		self.pingInterval = pingInterval
		draftKey = "hare.draft.\(agentID)"
		draft = defaults.string(forKey: draftKey) ?? ""
		if let orgID, let cached = cache.load(CachedChatSession.self, for: .chatSession(orgID: orgID, agentID: agentID)) {
			messages = cached.messages
			times = cached.times
			voiceEnabled = cached.voiceEnabled
			modelLabel = cached.modelLabel
			contextWindow = cached.contextWindow
			compactAfterTokens = cached.compactAfterTokens
			mcpServers = cached.mcpServers.map { Self.sanitized($0) }
		}
	}

	/// Whether a reply runs or a sent message waits for one.
	public var isBusy: Bool {
		activeRequestID != nil || !openRequests.isEmpty
	}

	/// The thread to draw: paged-in older messages ahead of the live window, the reply in progress ahead
	/// of the messages queued behind it.
	public var shown: [UIMessage] {
		var list: [UIMessage]
		if older.isEmpty {
			list = messages
		} else {
			let recent = recentWindow
			let live = Set(recent.map(\.id))
			list = older.filter { !live.contains($0.id) } + recent
		}
		if let streaming {
			if let index = list.firstIndex(where: { $0.id == streaming.id }) {
				list[index] = streaming
			} else {
				list.insert(streaming, at: list.firstIndex { queuedIDs.contains($0.id) } ?? list.endIndex)
			}
		}
		return list
	}

	/// The messages after the newest compaction summary: the window the agent keeps verbatim.
	private var recentWindow: [UIMessage] {
		guard let last = messages.lastIndex(where: { $0.id.hasPrefix(Self.summaryPrefix) }) else { return messages }
		return Array(messages[(last + 1)...])
	}

	/// Whether the last turn can be asked again: it failed or was answered, and its question is still here.
	public var canRetry: Bool {
		status == .connected && !isBusy && (errorText != nil || shown.last?.role == .assistant)
			&& messages.contains { $0.role == .user }
	}

	/// The newest message that is not waiting for its turn: the one Retry belongs to.
	public var latestID: String? {
		shown.last { !queuedIDs.contains($0.id) }?.id
	}

	/// The message `errorText` belongs under: the partial reply, or the question when there was no reply.
	public var failedMessageID: String? {
		guard errorText != nil else { return nil }
		// The agent may have stored the partial reply under another id since.
		return shown.contains { $0.id == failedID } ? failedID : latestID
	}

	// MARK: - Connection

	/// Connects, and reconnects with a fresh token whenever the socket drops, until the task is cancelled.
	public func run() async {
		var attempt = 0
		while !Task.isCancelled {
			status = connectedBefore ? .reconnecting : .connecting
			do {
				let socket = try await connector()
				self.socket = socket
				let heartbeat = Task { [pingInterval] in await Self.closeWhenDead(socket, every: pingInterval) }
				defer { heartbeat.cancel() }
				try await socket.send(resumeRequest())
				Task { await refreshMcpServers() }
				Task { await refreshSubAgentMcpServers() }
				Task { await refreshElicitations() }
				try await withTaskCancellationHandler {
					while true {
						let text = try await socket.receive()
						attempt = 0
						handle(text)
					}
				} onCancel: {
					socket.close()
				}
			} catch {
				if Task.isCancelled { break }
				connectionError = error.localizedDescription
				if case SignInError.notSignedIn = error {
					notice = error.localizedDescription
					break
				}
			}
			dropSocket()
			attempt += 1
			try? await Task.sleep(for: retryDelay(attempt))
		}
		dropSocket()
		activeRequestID = nil
		streaming = nil
		openRequests = []
		probedRequests = []
	}

	/// Asks for the reply in progress, if any (stream resume). Naming the requests still open here makes the
	/// agent also report the ones that ended while the socket was down.
	private func resumeRequest() -> String {
		probedRequests = openRequests.map(\.request)
		if let activeRequestID, !probedRequests.contains(activeRequestID) { probedRequests.append(activeRequestID) }
		var frame: JSONValue = ["type": "cf_agent_stream_resume_request"]
		if !probedRequests.isEmpty { frame["requestIds"] = .array(probedRequests.map { .string($0) }) }
		return Self.encode(frame)
	}

	/// Pings the socket until cancelled, closing it (which ends `receive` and reconnects) once it stops answering.
	private static func closeWhenDead(_ socket: any ChatSocket, every interval: Duration) async {
		while true {
			try? await Task.sleep(for: interval)
			if Task.isCancelled { return }
			guard await socket.isAlive(timeout: .seconds(10)) else {
				socket.close()
				return
			}
		}
	}

	private func dropSocket() {
		socket?.close()
		socket = nil
		// A resumed stream replays from its first chunk. `streaming` stays up until then.
		reducers = [:]
		for (_, call) in calls { call.resume(throwing: ChatError.notConnected) }
		calls = [:]
		if status == .connected { status = .reconnecting }
	}

	// MARK: - Attachments

	/// Validates and stages a file attachment in the composer.
	public func addPendingAttachment(filename: String, mediaType: String?, data: Data) throws {
		guard pendingAttachments.count < AttachmentLimits.maxPerMessage else {
			throw AttachmentError.tooManyFiles(max: AttachmentLimits.maxPerMessage)
		}
		guard !data.isEmpty else {
			throw AttachmentError.emptyFile(filename)
		}
		guard data.count <= AttachmentLimits.maxBytes else {
			throw AttachmentError.tooLarge(filename: filename, maxBytes: AttachmentLimits.maxBytes)
		}
		guard let resolvedType = AttachmentLimits.resolveMediaType(filename: filename, declaredMediaType: mediaType) else {
			throw AttachmentError.unsupportedType(filename)
		}
		let safeName = AttachmentLimits.sanitizeFilename(filename, mediaType: resolvedType)
		pendingAttachments.append(PendingAttachment(filename: safeName, mediaType: resolvedType, data: data))
		notice = nil
	}

	public func removePendingAttachment(id: UUID) {
		pendingAttachments.removeAll { $0.id == id }
	}

	public func clearPendingAttachments() {
		pendingAttachments = []
	}

	// MARK: - Actions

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
		guard status == .connected, !isBusy, let lastUser = messages.lastIndex(where: { $0.role == .user }) else { return }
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
	private func loadThread() async {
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

	private func loadSettings() async {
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

	private func loadTimes() async {
		let ids = shown.map(\.id).filter { times[$0] == nil }
		guard !ids.isEmpty, let result = try? await call("getMessageTimes", [.array(ids.map { .string($0) })]).object else { return }
		for (id, value) in result {
			if let ms = value.number { times[id] = Date(timeIntervalSince1970: ms / 1000) }
		}
		persistCache()
	}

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
			// The agent replays the stream from its first chunk.
			reducers[id] = MessageStreamReducer()
			activeRequestID = id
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
	private static func sanitized(_ status: McpServerStatus) -> McpServerStatus {
		McpServerStatus(
			name: status.name, url: status.url, state: status.state,
			authUrl: httpsURL(status.authUrl), error: status.error
		)
	}

	/// Drops any non-https sign-in URL from every server a sub-agent reports.
	private static func sanitized(_ status: SubAgentMcpStatus) -> SubAgentMcpStatus {
		SubAgentMcpStatus(
			agentId: status.agentId, agentName: status.agentName,
			servers: status.servers.map { Self.sanitized($0) }
		)
	}

	private func handleResponse(id: String, frame: JSONValue) {
		let body = frame["body"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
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
			activeRequestID = id
			streaming = reducer.message
			if let error = reducer.errorText { errorText = error }
		}
		if frame["done"]?.bool == true {
			let failed = reducers[id]?.errorText != nil
			finish(id)
			if failed { failedID = latestID }
		}
	}

	/// A request ended: its reply stays in the thread until the agent sends the stored one. A reply cut off
	/// with an earlier socket (no reducer) may be partial, so it never replaces a stored one.
	private func finish(_ id: String) {
		let complete = reducers.removeValue(forKey: id)?.message
		if let reply = complete ?? (activeRequestID == id ? streaming : nil), !reply.parts.isEmpty {
			if let index = messages.firstIndex(where: { $0.id == reply.id }) {
				if complete != nil { messages[index] = reply }
			} else {
				messages.insert(reply, at: messages.firstIndex { queuedIDs.contains($0.id) } ?? messages.endIndex)
			}
		}
		if activeRequestID == id {
			activeRequestID = nil
			streaming = nil
		}
		openRequests.removeAll { $0.request == id }
		persistCache()
		if !isBusy { Task { await loadTimes() } }
	}

	/// Clears any completed or stale request state once `cf_agent_chat_messages` delivers the persisted thread.
	private func reconcileAfterThreadSync() {
		let completed = openRequests.compactMap { entry -> String? in
			guard let messageID = entry.message,
				messages.contains(where: { $0.id == messageID }),
				!queuedIDs.contains(messageID),
				messages.last?.id != messageID,
				entry.request != activeRequestID || streaming == nil
			else { return nil }
			return entry.request
		}
		for id in completed {
			reducers.removeValue(forKey: id)
			openRequests.removeAll { $0.request == id }
		}
		if activeRequestID == nil, queuedIDs.isEmpty, let streamingID = streaming?.id,
			messages.contains(where: { $0.id == streamingID })
		{
			streaming = nil
		}
	}

	private func persistCache() {
		guard let orgID else { return }
		let recent = Array(messages.suffix(Self.pageSize))
		let recentIDs = Set(recent.map(\.id))
		let recentTimes = times.filter { recentIDs.contains($0.key) }
		let snapshot = CachedChatSession(
			messages: recent,
			times: recentTimes,
			voiceEnabled: voiceEnabled,
			modelLabel: modelLabel,
			contextWindow: contextWindow,
			compactAfterTokens: compactAfterTokens,
			mcpServers: mcpServers
		)
		cache.save(snapshot, for: .chatSession(orgID: orgID, agentID: agentID))
	}

	// MARK: - JSON

	private nonisolated static let sharedEncoder = Mutex(JSONEncoder())
	private nonisolated static let sharedDecoder = Mutex(JSONDecoder())

	static func encode(_ value: JSONValue) -> String {
		value.jsonString
	}

	/// The messages in `list` that decode, so one malformed message doesn't hide the thread.
	private static func messages(from list: [JSONValue]) -> [UIMessage] {
		list.compactMap(UIMessage.init(json:))
	}

	private static func decodeMessagesStrict(from value: JSONValue) throws -> [UIMessage] {
		if case .array(let list) = value {
			var result: [UIMessage] = []
			result.reserveCapacity(list.count)
			var allDecoded = true
			for item in list {
				if let message = UIMessage(json: item) {
					result.append(message)
				} else {
					allDecoded = false
					break
				}
			}
			if allDecoded { return result }
		}
		return try decode([UIMessage].self, from: value)
	}

	nonisolated static func decode<T: Decodable & Sendable>(_ type: T.Type, from value: JSONValue) throws -> T {
		let data = try sharedEncoder.withLock { try $0.encode(value) }
		return try sharedDecoder.withLock { try $0.decode(type, from: data) }
	}

	/// Encodes an RPC argument into the `JSONValue` shape `call` sends.
	private nonisolated static func jsonArgument<T: Encodable & Sendable>(_ value: T) throws -> JSONValue {
		let data = try sharedEncoder.withLock { try $0.encode(value) }
		return try sharedDecoder.withLock { try $0.decode(JSONValue.self, from: data) }
	}
}
