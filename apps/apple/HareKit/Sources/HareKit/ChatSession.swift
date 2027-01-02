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

	public internal(set) var status: Status = .connecting
	/// The thread the agent sent (its verbatim window), plus messages sent since.
	public internal(set) var messages: [UIMessage] = []
	/// Older messages paged in through `getHistoryPage`, oldest first.
	public internal(set) var older: [UIMessage] = []
	/// Messages waiting behind the reply in progress.
	public internal(set) var queuedIDs: Set<String> = []
	/// Sub-agent runs under this thread's tool calls (`agent-tool-event`), live while this socket is open.
	public internal(set) var subAgents = SubAgentRuns()
	/// Background (async) tool runs under this thread's tool calls (`hare_async_tool_event`).
	public internal(set) var asyncTools = AsyncToolRuns()
	/// The reply streaming now, as the chunks so far describe it.
	public internal(set) var streaming: UIMessage?
	/// The last turn's error, until the next send or retry.
	public internal(set) var errorText: String?
	/// The newest message when the turn behind `errorText` ended, which is where that turn stopped.
	var failedID: String?
	/// A failure outside a turn (sending, answering an approval). Not a reason to retry the reply.
	public internal(set) var notice: String?
	/// Why the last page of older messages didn't load, shown where they would appear.
	public internal(set) var historyError: String?
	/// Why the socket is not connected yet, until the agent answers; shown instead of a bare spinner.
	public internal(set) var connectionError: String?
	/// Whether the agent has sent the thread, so an empty one is really empty.
	public internal(set) var hasThread = false
	public internal(set) var hasOlder = true
	public internal(set) var isLoadingOlder = false
	/// When each shown message was written.
	public internal(set) var times: [String: Date] = [:]
	/// Whether the agent takes calls: voice on in its definition and for the org (`getSettings`).
	public internal(set) var voiceEnabled = false
	/// Whether speaking over the agent interrupts its reply (`voice.live.vad.interruptOnSpeech`).
	/// Defaults to `false` so speaker bleed and ambient noise do not interrupt mid-reply.
	public internal(set) var voiceInterruptOnSpeech = false
	/// Active voice call mode (`pipeline`, `live`, or `dual`) from `getSettings`.
	public internal(set) var voiceMode = "pipeline"
	/// Live voice model id when `voiceMode` is `live` or `dual`, or nil in `pipeline` mode.
	public internal(set) var liveModel: String?
	/// Active model label, context window capacity, and auto-compact threshold (`getSettings`).
	public internal(set) var modelLabel: String?
	public internal(set) var contextWindow: Int?
	public internal(set) var compactAfterTokens: Int?
	/// This member's connection state to each MCP server in the definition (`getMcpStatus` and broadcasts).
	public internal(set) var mcpServers: [McpServerStatus] = []
	/// The servers this member has to sign in to, retry or fix before the agent can use them.
	public var mcpServersNeedingAction: [McpServerStatus] { mcpServers.filter(\.needsAction) }
	/// Each sub-agent's MCP servers as its own instance sees them (`getSubAgentMcpStatus`). A sub-agent's
	/// sign-in is broadcast only to its own socket, so this list is refreshed rather than broadcast.
	public internal(set) var subAgentMcpServers: [SubAgentMcpStatus] = []
	/// Every server needing the member, this agent's and each sub-agent's, for the toolbar count.
	public var mcpServersNeedingActionCount: Int {
		var total = 0
		for server in mcpServers where server.needsAction { total += 1 }
		for agent in subAgentMcpServers {
			for server in agent.servers where server.needsAction { total += 1 }
		}
		return total
	}
	/// Whether any sub-agent server is still working toward a state a refresh could settle.
	public var hasUnfinishedSubAgentMcpServers: Bool {
		subAgentMcpServers.contains { agent in
			agent.servers.contains { $0.state != .ready && $0.state != .rejected }
		}
	}
	/// MCP server elicitation prompts waiting for this member's answer (`getElicitations` and `hare_elicitations`).
	public internal(set) var elicitations: [ElicitationPrompt] = []
	/// Uploads one staged attachment for this agent thread before the chat message is sent.
	public typealias FileUploader = @Sendable (
		_ filename: String, _ mediaType: String, _ data: Data
	) async throws -> UploadedFile

	/// Files staged in the composer to upload and send with the next message.
	public internal(set) var pendingAttachments: [PendingAttachment] = []
	/// True while staged attachments are being uploaded before sending the message.
	public internal(set) var isUploadingAttachments = false
	/// The unsent message, kept per agent across launches.
	public var draft: String {
		didSet { defaults.set(draft, forKey: draftKey) }
	}

	/// Whether the composer has content (text or staged files) and is ready to send.
	public var canSendDraft: Bool {
		status == .connected && !isUploadingAttachments
			&& (!pendingAttachments.isEmpty || draft.contains(where: { !$0.isWhitespace }))
	}

	public static let pageSize = 50
	/// How often sub-agent MCP servers are reread while one is unfinished; their sign-in completes on their own socket.
	public nonisolated static let subAgentMcpRefreshInterval: Duration = .seconds(5)
	/// Id prefix of the summary message a compaction shows in place of older messages.
	public nonisolated static let summaryPrefix = "compaction_"

	/// Whether the reader has scrolled away from the newest messages, so a growing reply can show in fewer updates.
	public var readerIsAway = false {
		didSet { if !readerIsAway { showWaitingText() } }
	}
	/// The least time between two updates to `streaming` for text alone.
	var streamingInterval: Duration { .milliseconds(readerIsAway ? 500 : 100) }

	let agentID: String
	let orgID: Org.ID?
	let cache: any LocalCache
	let connector: ChatConnector
	let uploader: FileUploader?
	let defaults: UserDefaults
	let draftKey: String
	let retryDelay: @Sendable (Int) -> Duration
	let pingInterval: Duration
	var socket: (any ChatSocket)?
	var connectedBefore = false
	var reducers: [String: MessageStreamReducer] = [:]
	var activeRequestID: String?
	/// Runs until text that arrived since the last update to `streaming` may show.
	var streamingUpdate: Task<Void, Never>?
	/// Requests sent and not yet done, in order, with the user message each carried.
	var openRequests: [(request: String, message: String?)] = []
	/// The requests the last resume request asked about; `cf_agent_stream_resume_none` answers for these only.
	var probedRequests: [String] = []
	var calls: [String: CheckedContinuation<JSONValue, any Error>] = [:]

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
		// `-HareResetDraft YES` (UI tests) starts each launch with an empty composer; the draft
		// otherwise persists across launches and a previous test's text would enable Send at once.
		if defaults.bool(forKey: "HareResetDraft") { defaults.removeObject(forKey: draftKey) }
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

	/// Sub-agent runs still working, in start order: shown at the end of the thread, with Stop.
	public var runningSubAgentRuns: [SubAgentRun] { subAgents.runningRuns }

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
	var recentWindow: [UIMessage] {
		guard let last = messages.lastIndex(where: { $0.id.hasPrefix(Self.summaryPrefix) }) else { return messages }
		return Array(messages[(last + 1)...])
	}

	/// Whether the last turn can be asked again: it failed or was answered, and its question is still here.
	public var canRetry: Bool {
		guard status == .connected, !isBusy else { return false }
		if errorText == nil {
			let lastRole: UIMessage.Role? =
				if older.isEmpty, streaming == nil {
					messages.last?.role
				} else {
					shown.last?.role
				}
			guard lastRole == .assistant else { return false }
		}
		return messages.contains { $0.role == .user }
	}

	/// The newest message that is not waiting for its turn: the one Retry belongs to.
	public var latestID: String? {
		if older.isEmpty, streaming == nil {
			return messages.last { !queuedIDs.contains($0.id) }?.id
		}
		return shown.last { !queuedIDs.contains($0.id) }?.id
	}

	/// The message `errorText` belongs under: the partial reply, or the question when there was no reply.
	public var failedMessageID: String? {
		guard errorText != nil else { return nil }
		// The agent may have stored the partial reply under another id since.
		if let failedID {
			if older.isEmpty, streaming == nil {
				if messages.contains(where: { $0.id == failedID }) { return failedID }
			} else if shown.contains(where: { $0.id == failedID }) {
				return failedID
			}
		}
		return latestID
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
		// A resumed stream replays from its first chunk. `streaming` stays up until then, with the text still waiting.
		showWaitingText()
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

	// MARK: - Cache & JSON

	func persistCache() {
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

	private nonisolated static let sharedEncoder = Mutex(JSONEncoder())
	private nonisolated static let sharedDecoder = Mutex(JSONDecoder())

	static func encode(_ value: JSONValue) -> String {
		value.jsonString
	}

	/// The messages in `list` that decode, so one malformed message doesn't hide the thread.
	static func messages(from list: [JSONValue]) -> [UIMessage] {
		list.compactMap(UIMessage.init(json:))
	}

	static func decodeMessagesStrict(from value: JSONValue) throws -> [UIMessage] {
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
	nonisolated static func jsonArgument<T: Encodable & Sendable>(_ value: T) throws -> JSONValue {
		let data = try sharedEncoder.withLock { try $0.encode(value) }
		return try sharedDecoder.withLock { try $0.decode(JSONValue.self, from: data) }
	}
}
