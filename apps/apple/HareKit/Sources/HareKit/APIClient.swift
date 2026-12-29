import Foundation

public enum APIError: LocalizedError, Equatable {
	/// A non-2xx response with hare's `{ error, message }` body (or the status alone).
	case server(status: Int, error: String, message: String)

	public var errorDescription: String? {
		switch self {
		case .server(_, _, let message): message
		}
	}
}

/// Sends HTTP requests; `URLSession` in the app, a fake in tests.
public protocol HTTPTransport: Sendable {
	func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
	/// Sends without following redirects, so an OAuth redirect's `Location` is visible.
	func sendWithoutRedirects(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

public extension HTTPTransport {
	/// Fakes that return a 3xx response themselves can use this default.
	func sendWithoutRedirects(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
		try await send(request)
	}
}

extension URLSession: HTTPTransport {
	public func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
		let (data, response) = try await data(for: request)
		guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
		return (data, http)
	}

	public func sendWithoutRedirects(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
		let (data, response) = try await data(for: request, delegate: NoRedirectDelegate())
		guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
		return (data, http)
	}
}

private final class NoRedirectDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
	func urlSession(
		_ session: URLSession,
		task: URLSessionTask,
		willPerformHTTPRedirection response: HTTPURLResponse,
		newRequest request: URLRequest,
		completionHandler: @escaping (URLRequest?) -> Void
	) {
		completionHandler(nil)
	}
}

/// The real client: GitHub sign-in through hare-web's OAuth provider (authorization code + PKCE), tokens in a
/// `TokenStore` (the Keychain), and `/api/v1` with the access token as bearer. It refreshes a stale access
/// token before a call and once more after a 401; a refused refresh signs out.
public actor APIClient: HareClient {
	public let baseURL: URL
	private let flow: OAuthFlow
	private let transport: any HTTPTransport
	private let store: any TokenStore
	private let chatTransport: ChatTransport
	private var refreshing: Task<TokenSet, any Error>?
	private var onSessionInvalidated: (@Sendable () -> Void)?
	/// Connect tokens for reading threads over HTTP, by agent, reused until shortly before they expire.
	private var threadTokens: [Agent.ID: (token: ConnectToken, fetchedAt: Date)] = [:]

	public init(
		baseURL: URL, store: any TokenStore = KeychainTokenStore(), transport: any HTTPTransport = URLSession.shared,
		chatTransport: ChatTransport = .platformDefault
	) {
		self.baseURL = baseURL
		flow = OAuthFlow(baseURL: baseURL)
		self.store = store
		self.transport = transport
		self.chatTransport = chatTransport
	}

	public func setSessionInvalidatedHandler(_ handler: (@Sendable () -> Void)?) {
		onSessionInvalidated = handler
	}

	public func hasSession() async -> Bool {
		(try? store.load()) != nil
	}

	public func signIn(using authenticate: WebAuthenticate) async throws {
		let pkce = PKCE()
		let state = PKCE.randomURLSafe(byteCount: 16)
		let callback = try await authenticate(flow.authorizeURL(pkce: pkce, state: state), OAuthClient.callbackScheme)
		let code = try flow.code(from: callback, expectedState: state)
		let tokens = try await tokenRequest(flow.codeExchangeRequest(code: code, pkce: pkce))
		try store.save(tokens)
	}

	/// Native Sign in with Apple: hare-web verifies the identity token and starts a browser session,
	/// which authorizes the `hare-apple` PKCE client, then its code is exchanged for Keychain tokens.
	public func signInWithApple(_ credential: AppleSignInCredential) async throws {
		guard !credential.identityToken.isEmpty else {
			throw SignInError.denied("Apple returned no identity token")
		}
		let (data, response) = try await transport.send(flow.appleSignInRequest(credential))
		guard (200..<300).contains(response.statusCode) else {
			struct AppleErrorBody: Decodable {
				let message: String?
				let error: String?
				let code: String?
			}
			let body = try? JSONDecoder().decode(AppleErrorBody.self, from: data)
			let reason = body?.message ?? body?.error ?? body?.code ?? "HTTP \(response.statusCode)"
			if response.statusCode >= 500 { throw Self.apiError(data, response) }
			throw SignInError.denied(reason)
		}
		guard let cookie = OAuthFlow.cookieHeader(from: response) else {
			throw SignInError.tokenRequestFailed("hare-web did not set a session cookie")
		}

		let pkce = PKCE()
		let state = PKCE.randomURLSafe(byteCount: 16)
		var authorize = URLRequest(url: flow.authorizeURL(pkce: pkce, state: state))
		authorize.httpMethod = "GET"
		authorize.httpShouldHandleCookies = false
		authorize.cachePolicy = .reloadIgnoringLocalCacheData
		authorize.setValue(cookie, forHTTPHeaderField: "Cookie")
		// No `Accept: application/json`: hare-web then answers with the 302 Location for `hare://oauth/callback`.
		let (authorizeData, authorizeResponse) = try await transport.sendWithoutRedirects(authorize)
		guard let location = authorizeResponse.value(forHTTPHeaderField: "Location"),
			let callback = URL(string: location, relativeTo: baseURL)?.absoluteURL,
			callback.scheme == OAuthClient.callbackScheme
		else {
			if authorizeResponse.statusCode >= 500 { throw Self.apiError(authorizeData, authorizeResponse) }
			let locationPath = authorizeResponse.value(forHTTPHeaderField: "Location")
				.flatMap { URL(string: $0, relativeTo: baseURL)?.path }
			let detail = locationPath.map { "HTTP \(authorizeResponse.statusCode) -> \($0)" }
				?? "HTTP \(authorizeResponse.statusCode)"
			throw SignInError.tokenRequestFailed(
				"hare-web did not complete the native redirect (\(detail))")
		}
		let code = try flow.code(from: callback, expectedState: state)
		let tokens = try await tokenRequest(flow.codeExchangeRequest(code: code, pkce: pkce))
		try store.save(tokens)
	}

	public func signOut() async {
		refreshing?.cancel()
		refreshing = nil
		threadTokens = [:]
		try? store.clear()
	}

	public func deleteAccount() async throws {
		let (data, response) = try await send("me", method: "DELETE")
		guard (200..<300).contains(response.statusCode) else { throw Self.apiError(data, response) }
		refreshing?.cancel()
		refreshing = nil
		threadTokens = [:]
		try? store.clear()
	}

	public func orgs() async throws -> [Org] {
		try await get(Me.self, "me").orgs
	}

	public func currentUser() async throws -> Me.User? {
		try await me().user
	}

	public func me() async throws -> Me {
		try await get(Me.self, "me")
	}

	public func agents(orgId: Org.ID) async throws -> [Agent] {
		try await get(AgentsResponse.self, "orgs/\(escape(orgId))/agents").agents
	}

	// MARK: - Agent Lifecycle & Skills

	public func agentOptions(orgId: Org.ID) async throws -> AgentOptions {
		try await get(AgentOptions.self, "orgs/\(escape(orgId))/agents/options")
	}

	public func createAgent(
		orgId: Org.ID, templateId: String, name: String, modelId: String
	) async throws -> CreateAgentResponse {
		let body = CreateAgentRequest(templateId: templateId, name: name, modelId: modelId)
		return try await call(
			CreateAgentResponse.self, "orgs/\(escape(orgId))/agents", method: "POST",
			body: try JSONEncoder().encode(body))
	}

	public func setAgentPaused(
		orgId: Org.ID, agentId: Agent.ID, paused: Bool
	) async throws -> SetAgentPausedResponse {
		let body: JSONValue = ["paused": .bool(paused)]
		return try await call(
			SetAgentPausedResponse.self, "orgs/\(escape(orgId))/agents/\(escape(agentId))/paused", method: "PUT",
			body: try JSONEncoder().encode(body))
	}

	public func listAgentSkills(orgId: Org.ID, agentId: Agent.ID) async throws -> [AgentSkill] {
		try await get(AgentSkillsResponse.self, "orgs/\(escape(orgId))/agents/\(escape(agentId))/skills").skills
	}

	public func saveAgentSkill(
		orgId: Org.ID, agentId: Agent.ID, slug: String, input: AgentSkillInput
	) async throws -> SaveAgentSkillResponse {
		try await call(
			SaveAgentSkillResponse.self,
			"orgs/\(escape(orgId))/agents/\(escape(agentId))/skills/\(escape(slug))", method: "PUT",
			body: try JSONEncoder().encode(input))
	}

	public func deleteAgentSkill(
		orgId: Org.ID, agentId: Agent.ID, slug: String
	) async throws -> DeleteAgentSkillResponse {
		try await call(
			DeleteAgentSkillResponse.self,
			"orgs/\(escape(orgId))/agents/\(escape(agentId))/skills/\(escape(slug))", method: "DELETE")
	}

	// MARK: - Agent Export & Import

	public func exportAgent(orgId: Org.ID, agentId: Agent.ID) async throws -> AgentExportResponse {
		try await get(
			AgentExportResponse.self, "orgs/\(escape(orgId))/agents/\(escape(agentId))/export")
	}

	public func previewImport(
		orgId: Org.ID, definition: JSONValue
	) async throws -> AgentImportPreviewResponse {
		let body: JSONValue = ["definition": definition]
		return try await call(
			AgentImportPreviewResponse.self, "orgs/\(escape(orgId))/agents/import/preview",
			method: "POST", body: try JSONEncoder().encode(body))
	}

	public func importAgent(
		orgId: Org.ID, definition: JSONValue
	) async throws -> AgentImportResponse {
		let body: JSONValue = ["definition": definition]
		return try await call(
			AgentImportResponse.self, "orgs/\(escape(orgId))/agents/import", method: "POST",
			body: try JSONEncoder().encode(body))
	}

	// MARK: - APNs Push Devices & Notification Preferences

	public func pushDevices() async throws -> [PushDevice] {
		try await get(PushDevicesResponse.self, "me/push-devices").devices
	}

	public func registerPushDevice(
		token: String, platform: PushDevice.Platform
	) async throws -> PushDevice {
		let body = RegisterPushDeviceRequest(token: token, platform: platform)
		return try await call(
			PushDevice.self, "me/push-devices", method: "POST",
			body: try JSONEncoder().encode(body))
	}

	public func unregisterPushDevice(token: String) async throws -> DeletePushDeviceResponse {
		let payload = ["token": token]
		return try await call(
			DeletePushDeviceResponse.self, "me/push-devices", method: "DELETE",
			body: try JSONEncoder().encode(payload))
	}

	public func notificationPreferences() async throws -> NotificationPreferences {
		try await get(NotificationPreferences.self, "me/notification-preferences")
	}

	public func updateNotificationPreferences(
		_ preferences: NotificationPreferences
	) async throws -> NotificationPreferences {
		try await call(
			NotificationPreferences.self, "me/notification-preferences", method: "PUT",
			body: try JSONEncoder().encode(preferences))
	}

	public func updateNotificationPreferences(
		_ update: NotificationPreferencesUpdate
	) async throws -> NotificationPreferences {
		try await call(
			NotificationPreferences.self, "me/notification-preferences", method: "PUT",
			body: try JSONEncoder().encode(update))
	}

	// MARK: - DAG Workflows & Approvals

	public func listWorkflowRuns(
		orgId: Org.ID, agentId: Agent.ID, limit: Int = 20
	) async throws -> [WorkflowRunSummary] {
		let clamped = min(max(limit, 1), 100)
		return try await get(
			WorkflowRunsResponse.self,
			"orgs/\(escape(orgId))/agents/\(escape(agentId))/workflow-runs?limit=\(clamped)"
		).runs
	}

	public func getWorkflowRun(
		orgId: Org.ID, agentId: Agent.ID, runId: String
	) async throws -> WorkflowRunDetail {
		try await get(
			WorkflowRunDetail.self,
			"orgs/\(escape(orgId))/agents/\(escape(agentId))/workflow-runs/\(escape(runId))")
	}

	public func startWorkflowRun(
		orgId: Org.ID, agentId: Agent.ID, workflow: String, input: String, idempotencyKey: String? = nil
	) async throws -> WorkflowRunDetail {
		let body = StartWorkflowRunRequest(workflow: workflow, input: input, idempotencyKey: idempotencyKey)
		return try await call(
			WorkflowRunDetail.self,
			"orgs/\(escape(orgId))/agents/\(escape(agentId))/workflow-runs", method: "POST",
			body: try JSONEncoder().encode(body))
	}

	public func cancelWorkflowRun(
		orgId: Org.ID, agentId: Agent.ID, runId: String
	) async throws -> WorkflowRunDetail {
		try await call(
			WorkflowRunDetail.self,
			"orgs/\(escape(orgId))/agents/\(escape(agentId))/workflow-runs/\(escape(runId))/cancel",
			method: "POST")
	}

	public func decideWorkflowApproval(
		orgId: Org.ID, agentId: Agent.ID, runId: String, stepId: String, approved: Bool, reason: String? = nil
	) async throws -> WorkflowRunDetail {
		let body = DecideWorkflowApprovalRequest(approved: approved, reason: reason)
		return try await call(
			WorkflowRunDetail.self,
			"orgs/\(escape(orgId))/agents/\(escape(agentId))/workflow-runs/\(escape(runId))/approvals/\(escape(stepId))",
			method: "POST",
			body: try JSONEncoder().encode(body))
	}

	// MARK: - Agent Webhooks

	public func getAgentWebhook(orgId: Org.ID, agentId: Agent.ID) async throws -> AgentWebhook {
		try await get(AgentWebhook.self, "orgs/\(escape(orgId))/agents/\(escape(agentId))/webhook")
	}

	/// Creates the agent's inbound webhook or rotates its signing secret. The returned `secret` is shown once.
	public func createOrRotateAgentWebhook(
		orgId: Org.ID, agentId: Agent.ID
	) async throws -> AgentWebhookCreated {
		try await call(
			AgentWebhookCreated.self,
			"orgs/\(escape(orgId))/agents/\(escape(agentId))/webhook", method: "POST")
	}

	public func setAgentWebhookEnabled(
		orgId: Org.ID, agentId: Agent.ID, enabled: Bool
	) async throws -> AgentWebhook {
		let input = AgentWebhookEnabledInput(enabled: enabled)
		return try await call(
			AgentWebhook.self,
			"orgs/\(escape(orgId))/agents/\(escape(agentId))/webhook", method: "PATCH",
			body: try JSONEncoder().encode(input))
	}

	public func deleteAgentWebhook(
		orgId: Org.ID, agentId: Agent.ID
	) async throws -> DeleteAgentWebhookResponse {
		try await call(
			DeleteAgentWebhookResponse.self,
			"orgs/\(escape(orgId))/agents/\(escape(agentId))/webhook", method: "DELETE")
	}

	public func activity(orgId: Org.ID, days: Int) async throws -> Activity {
		try await get(Activity.self, "orgs/\(escape(orgId))/activity?days=\(days)")
	}

	/// The canonical connect-token endpoint is scoped by agent alone: `POST /api/v1/agents/:agentId/connect-token`.
	/// `orgId` is kept for source compatibility and is no longer part of the request.
	public func connectToken(orgId: Org.ID, agentId: Agent.ID) async throws -> ConnectToken {
		try await connectToken(agentId: agentId)
	}

	public func connectToken(agentId: Agent.ID) async throws -> ConnectToken {
		try await call(ConnectToken.self, "agents/\(escape(agentId))/connect-token", method: "POST")
	}

	/// A fresh connect token per call, so every reconnect presents a live one.
	public func openChat(orgId: Org.ID, agentId: Agent.ID) async throws -> any ChatSocket {
		if chatTransport == .http {
			return HTTPChatSocket(
				thread: { try await self.thread(orgId: orgId, agentId: agentId) },
				run: { prompt, files, idempotencyKey in
					try await self.runAgent(
						orgId: orgId, agentId: agentId, prompt: prompt, files: files, idempotencyKey: idempotencyKey)
				})
		}
		let token = try await connectToken(orgId: orgId, agentId: agentId)
		return URLSessionChatSocket(url: URLSessionChatSocket.url(baseURL: baseURL, token: token))
	}

	/// The member's stored thread with an agent, as raw `UIMessage`s (`GET /agents/{agent}/{name}/get-messages`).
	func thread(orgId: Org.ID, agentId: Agent.ID) async throws -> [JSONValue] {
		var (data, response) = try await transport.send(threadRequest(orgId: orgId, agentId: agentId))
		if response.statusCode == 403 {
			// The connect token expired early or was refused: try once with a new one.
			threadTokens[agentId] = nil
			(data, response) = try await transport.send(threadRequest(orgId: orgId, agentId: agentId))
		}
		guard response.statusCode == 200 else { throw Self.apiError(data, response) }
		return try JSONDecoder().decode([JSONValue].self, from: data)
	}

	private func threadRequest(orgId: Org.ID, agentId: Agent.ID) async throws -> URLRequest {
		let token: ConnectToken
		// Tokens live five minutes.
		if let cached = threadTokens[agentId], Date.now.timeIntervalSince(cached.fetchedAt) < 240 {
			token = cached.token
		} else {
			token = try await connectToken(orgId: orgId, agentId: agentId)
			threadTokens[agentId] = (token, .now)
		}
		var request = URLRequest(url: HTTPChatSocket.threadURL(baseURL: baseURL, token: token))
		request.cachePolicy = .reloadIgnoringLocalCacheData
		return request
	}

	/// Runs one turn in the member's own thread and waits for the reply (`POST …/runs`, `thread: "main"`).
	func runAgent(
		orgId: Org.ID, agentId: Agent.ID, prompt: String, files: [FileAttachment] = [], idempotencyKey: String
	) async throws -> AgentRunResult {
		var object: [String: JSONValue] = [
			"prompt": .string(prompt),
			"thread": "main",
			"idempotencyKey": .string(idempotencyKey),
		]
		if !files.isEmpty {
			object["files"] = .array(files.map { file in
				var entry: [String: JSONValue] = [
					"url": .string(file.url),
					"mediaType": .string(file.mediaType),
				]
				if let filename = file.filename, !filename.isEmpty {
					entry["filename"] = .string(filename)
				}
				return .object(entry)
			})
		}
		return try await call(
			AgentRunResult.self, "orgs/\(escape(orgId))/agents/\(escape(agentId))/runs", method: "POST",
			body: try JSONEncoder().encode(JSONValue.object(object)), timeout: 600)
	}

	public func openVoice(orgId: Org.ID, agentId: Agent.ID) async throws -> any VoiceSocket {
		let token = try await connectToken(orgId: orgId, agentId: agentId)
		return URLSessionVoiceSocket(
			url: URLSessionChatSocket.url(baseURL: baseURL, token: token, supportsElicitation: false))
	}

	public func catalog(_ kind: CatalogKind) async throws -> [CatalogModel] {
		try await get(CatalogResponse.self, "catalog/\(kind.rawValue)").models
	}

	public func mcpCatalog(query: String? = nil, limit: Int = 24) async throws -> McpCatalogResponse {
		var components = URLComponents()
		components.path = "mcp/catalog"
		var items = [URLQueryItem(name: "limit", value: String(limit))]
		if let trimmed = query?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty {
			items.append(URLQueryItem(name: "q", value: trimmed))
		}
		components.queryItems = items
		return try await get(McpCatalogResponse.self, components.string ?? "mcp/catalog")
	}

	// MARK: - MCP Header Secrets

	public func getMcpServerSecretStatus(
		orgId: Org.ID, agentId: Agent.ID, serverName: String
	) async throws -> McpServerSecretStatus {
		try await get(
			McpServerSecretStatus.self,
			mcpServerSecretPath(orgId: orgId, agentId: agentId, serverName: serverName))
	}

	public func setMcpServerSecret(
		orgId: Org.ID, agentId: Agent.ID, serverName: String, input: McpServerSecretInput
	) async throws -> McpServerSecretStatus {
		try await call(
			McpServerSecretStatus.self,
			mcpServerSecretPath(orgId: orgId, agentId: agentId, serverName: serverName),
			method: "PUT",
			body: try JSONEncoder().encode(input))
	}

	public func clearMcpServerSecret(
		orgId: Org.ID, agentId: Agent.ID, serverName: String
	) async throws -> McpServerSecretStatus {
		try await call(
			McpServerSecretStatus.self,
			mcpServerSecretPath(orgId: orgId, agentId: agentId, serverName: serverName),
			method: "DELETE")
	}

	/// Percent-encodes every path segment, including `serverName`, so a slash in a server name stays one segment.
	private func mcpServerSecretPath(orgId: Org.ID, agentId: Agent.ID, serverName: String) -> String {
		"orgs/\(escape(orgId))/agents/\(escape(agentId))/mcp-servers/\(escape(serverName))/secret"
	}

	public func definitionSchema() async throws -> JSONValue {
		try await get(JSONValue.self, "schemas/agent-definition.v1.input.schema.json")
	}

	public func agentDefinition(orgId: Org.ID, agentId: Agent.ID) async throws -> AgentDefinitionResponse {
		try await get(AgentDefinitionResponse.self, "orgs/\(escape(orgId))/agents/\(escape(agentId))/definition")
	}

	public func settingsSpec(orgId: Org.ID, agentId: Agent.ID) async throws -> SettingsSpecResponse {
		try await get(SettingsSpecResponse.self, "orgs/\(escape(orgId))/agents/\(escape(agentId))/settings-spec")
	}

	public func saveVersion(orgId: Org.ID, agentId: Agent.ID, definition: JSONValue) async throws -> SaveVersionResponse {
		let body: JSONValue = ["definition": definition]
		return try await call(
			SaveVersionResponse.self, "orgs/\(escape(orgId))/agents/\(escape(agentId))/versions", method: "POST",
			body: try JSONEncoder().encode(body))
	}

	/// Reports a message for moderation review (`POST /api/v1/reports`).
	public func reportMessage(
		conversationId: Agent.ID, messageId: String, reason: String, details: String?
	) async throws -> ReportMessageResponse {
		let body = ReportMessageRequest(
			messageId: messageId, conversationId: conversationId, reason: reason, details: details)
		return try await call(
			ReportMessageResponse.self, "reports", method: "POST", body: try JSONEncoder().encode(body))
	}

	/// Uploads a chat file attachment via `multipart/form-data`.
	public func uploadFile(
		orgId: Org.ID, agentId: Agent.ID, filename: String, mediaType: String, data: Data
	) async throws -> UploadedFile {
		guard !data.isEmpty else { throw AttachmentError.emptyFile(filename) }
		guard data.count <= AttachmentLimits.maxBytes else {
			throw AttachmentError.tooLarge(filename: filename, maxBytes: AttachmentLimits.maxBytes)
		}
		guard let resolvedType = AttachmentLimits.resolveMediaType(filename: filename, declaredMediaType: mediaType) else {
			throw AttachmentError.unsupportedType(filename)
		}
		let safeName = AttachmentLimits.sanitizeFilename(filename, mediaType: resolvedType)
		var form = MultipartFormData()
		form.addFile(name: "file", filename: safeName, mediaType: resolvedType, data: data)
		form.addField(name: "filename", value: safeName)
		form.addField(name: "mediaType", value: resolvedType)
		let payload = form.finalize()
		let contentType = form.contentType
		let path = "orgs/\(escape(orgId))/agents/\(escape(agentId))/files"
		let (responseData, response) = try await sendAuthorized { token in
			var request = URLRequest(url: URL(string: "api/v1/\(path)", relativeTo: baseURL.appending(path: "/"))!.absoluteURL)
			request.httpMethod = "POST"
			request.timeoutInterval = 120
			request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
			request.setValue("application/json", forHTTPHeaderField: "Accept")
			request.setValue(contentType, forHTTPHeaderField: "Content-Type")
			request.httpBody = payload
			return request
		}
		guard (200..<300).contains(response.statusCode) else { throw Self.apiError(responseData, response) }
		return try JSONDecoder().decode(UploadedFile.self, from: responseData)
	}

	/// Downloads a file attachment, authenticating same-origin `/api/v1` URLs with the bearer token
	/// and never sending credentials to external origins.
	public func downloadFile(url: URL) async throws -> (data: Data, contentType: String?) {
		if url.scheme?.lowercased() == "data" {
			guard let decoded = AttachmentLimits.decodeDataURL(url.absoluteString) else {
				throw AttachmentError.invalidURL
			}
			return (decoded.data, decoded.mediaType)
		}
		if isSameOriginAPIURL(url) {
			let (data, response) = try await sendAuthorized { token in
				var request = URLRequest(url: url)
				request.httpMethod = "GET"
				request.timeoutInterval = 120
				request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
				request.setValue("*/*", forHTTPHeaderField: "Accept")
				return request
			}
			guard (200..<300).contains(response.statusCode) else { throw Self.apiError(data, response) }
			return (data, response.value(forHTTPHeaderField: "Content-Type"))
		}
		var request = URLRequest(url: url)
		request.httpMethod = "GET"
		request.timeoutInterval = 60
		let (data, response) = try await transport.send(request)
		guard (200..<300).contains(response.statusCode) else { throw Self.apiError(data, response) }
		return (data, response.value(forHTTPHeaderField: "Content-Type"))
	}

	private func isSameOriginAPIURL(_ url: URL) -> Bool {
		let targetPort = url.port ?? (url.scheme?.lowercased() == "https" ? 443 : 80)
		let basePort = baseURL.port ?? (baseURL.scheme?.lowercased() == "https" ? 443 : 80)
		return url.scheme?.lowercased() == baseURL.scheme?.lowercased()
			&& url.host?.lowercased() == baseURL.host?.lowercased()
			&& targetPort == basePort
			&& url.path.hasPrefix("/api/v1/")
	}

	// MARK: - Members & Invites

	public func membersAndInvites(orgId: Org.ID) async throws -> MembersAndInvitesResponse {
		try await get(MembersAndInvitesResponse.self, "orgs/\(escape(orgId))/members")
	}

	public func createInviteLink(orgId: Org.ID) async throws -> CreatedInviteResponse {
		try await call(CreatedInviteResponse.self, "orgs/\(escape(orgId))/invites", method: "POST")
	}

	public func revokeInvite(orgId: Org.ID, invitationId: String) async throws -> RevokedInviteResponse {
		try await call(
			RevokedInviteResponse.self, "orgs/\(escape(orgId))/invites/\(escape(invitationId))", method: "DELETE")
	}

	/// `POST /api/v1/invites/:invitationId/accept`.
	public func acceptInvite(invitationId: String) async throws -> AcceptedInviteResponse {
		try await call(
			AcceptedInviteResponse.self, "invites/\(escape(invitationId))/accept", method: "POST")
	}

	// MARK: - Connected OAuth Apps

	/// `GET /api/v1/me/connected-apps`.
	public func connectedApps() async throws -> [ConnectedOAuthApp] {
		try await get(ConnectedOAuthAppsResponse.self, "me/connected-apps").apps
	}

	/// `DELETE /api/v1/me/connected-apps/:consentId`.
	public func revokeConnectedApp(consentId: String) async throws -> RevokedConnectedOAuthAppResponse {
		try await call(
			RevokedConnectedOAuthAppResponse.self, "me/connected-apps/\(escape(consentId))", method: "DELETE")
	}

	// MARK: - Linked Sign-In Methods

	/// `GET /api/v1/me/linked-accounts`.
	public func linkedAccounts() async throws -> [LinkedAccount] {
		try await get(LinkedAccountsResponse.self, "me/linked-accounts").accounts
	}

	/// `DELETE /api/v1/me/linked-accounts/:accountId`.
	public func unlinkAccount(accountId: String) async throws -> UnlinkedAccountResponse {
		try await call(
			UnlinkedAccountResponse.self, "me/linked-accounts/\(escape(accountId))", method: "DELETE")
	}

	/// `PATCH /api/v1/orgs/:orgId/members/:memberId` with `{role}`.
	public func changeMemberRole(
		orgId: Org.ID, memberId: String, role: OrgRole
	) async throws -> UpdatedMemberRoleResponse {
		try await call(
			UpdatedMemberRoleResponse.self,
			"orgs/\(escape(orgId))/members/\(escape(memberId))",
			method: "PATCH",
			body: try JSONEncoder().encode(ChangeMemberRoleBody(role: role)))
	}

	/// `DELETE /api/v1/orgs/:orgId/members/:memberId`.
	public func removeMember(orgId: Org.ID, memberId: String) async throws -> RemovedMemberResponse {
		do {
			return try await call(
				RemovedMemberResponse.self,
				"orgs/\(escape(orgId))/members/\(escape(memberId))",
				method: "DELETE")
		} catch APIError.server(let status, let code, let message)
			where code == "YOU_CANNOT_LEAVE_THE_ORGANIZATION_AS_THE_ONLY_OWNER"
				|| message == "YOU_CANNOT_LEAVE_THE_ORGANIZATION_AS_THE_ONLY_OWNER"
		{
			throw APIError.server(
				status: status, error: code, message: "Only another owner can remove an owner.")
		}
	}

	/// `POST /api/v1/orgs/:orgId/leave`.
	public func leaveOrganization(orgId: Org.ID) async throws -> LeaveOrganizationResponse {
		try await call(
			LeaveOrganizationResponse.self, "orgs/\(escape(orgId))/leave", method: "POST")
	}

	// MARK: - Usage & Ledger

	public func usageSummary(orgId: Org.ID, detectedTimezone: String? = nil) async throws -> UsageSummary {
		var path = "orgs/\(escape(orgId))/usage"
		if let detectedTimezone, !detectedTimezone.isEmpty,
			let encoded = detectedTimezone.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed)
		{
			path += "?detectedTimezone=\(encoded)"
		}
		return try await get(UsageSummary.self, path)
	}

	public func setOrgTimezone(orgId: Org.ID, timezone: String) async throws -> SetOrgTimezoneResponse {
		let body: JSONValue = ["timezone": .string(timezone)]
		return try await call(
			SetOrgTimezoneResponse.self, "orgs/\(escape(orgId))/usage/timezone", method: "PATCH",
			body: try JSONEncoder().encode(body))
	}

	public func dailySpend(orgId: Org.ID, days: Int = 30) async throws -> DailySpendResponse {
		try await get(DailySpendResponse.self, "orgs/\(escape(orgId))/usage/daily?days=\(days)")
	}

	public func ledgerEntries(orgId: Org.ID, page: Int = 0, pageSize: Int = 25) async throws -> LedgerEntriesResponse {
		try await get(LedgerEntriesResponse.self, "orgs/\(escape(orgId))/usage/ledger?page=\(page)&pageSize=\(pageSize)")
	}

	// MARK: - BYOK Provider Keys

	public func providerKeys(orgId: Org.ID) async throws -> [OrgProviderKey] {
		try await get([OrgProviderKey].self, "orgs/\(escape(orgId))/provider-keys")
	}

	public func addProviderKey(
		orgId: Org.ID, provider: String, input: OrgProviderKeyInput
	) async throws -> OrgProviderKey {
		try await call(
			OrgProviderKey.self, "orgs/\(escape(orgId))/provider-keys/\(escape(provider))", method: "PUT",
			body: try JSONEncoder().encode(input))
	}

	public func rotateProviderKey(
		orgId: Org.ID, provider: String, input: OrgProviderKeyInput
	) async throws -> OrgProviderKey {
		try await call(
			OrgProviderKey.self, "orgs/\(escape(orgId))/provider-keys/\(escape(provider))/rotate", method: "POST",
			body: try JSONEncoder().encode(input))
	}

	public func testProviderKey(orgId: Org.ID, provider: String) async throws -> TestOrgProviderKeyResult {
		try await call(
			TestOrgProviderKeyResult.self, "orgs/\(escape(orgId))/provider-keys/\(escape(provider))/test",
			method: "POST")
	}

	public func checkProviderConnection(
		orgId: Org.ID, provider: String, input: OrgProviderKeyInput
	) async throws -> TestOrgProviderKeyResult {
		try await call(
			TestOrgProviderKeyResult.self, "orgs/\(escape(orgId))/provider-keys/\(escape(provider))/check",
			method: "POST", body: try JSONEncoder().encode(input))
	}

	public func providerModels(orgId: Org.ID, provider: String) async throws -> OrgProviderModelsResponse {
		try await get(
			OrgProviderModelsResponse.self, "orgs/\(escape(orgId))/provider-keys/\(escape(provider))/models")
	}

	public func deleteProviderKey(orgId: Org.ID, provider: String) async throws -> DeleteOrgProviderKeyResponse {
		try await call(
			DeleteOrgProviderKeyResponse.self, "orgs/\(escape(orgId))/provider-keys/\(escape(provider))",
			method: "DELETE")
	}

	// MARK: - Platform Admin

	public func isPlatformAdmin() async throws -> Bool {
		try await get(IsPlatformAdminResponse.self, "admin/me").isPlatformAdmin
	}

	public func adminOrgs() async throws -> [AdminOrg] {
		try await get([AdminOrg].self, "admin/orgs")
	}

	public func adminReconcileRuns() async throws -> [AdminReconcileRun] {
		try await get([AdminReconcileRun].self, "admin/reconcile-runs")
	}

	public func grantOrgCredits(
		orgId: Org.ID, amountUsd: String, ref: String? = nil
	) async throws -> GrantCreditsResponse {
		var body: [String: JSONValue] = ["amountUsd": .string(amountUsd)]
		if let ref { body["ref"] = .string(ref) }
		return try await call(
			GrantCreditsResponse.self, "admin/orgs/\(escape(orgId))/grant", method: "POST",
			body: try JSONEncoder().encode(JSONValue.object(body)))
	}

	public func setOrgCaps(
		orgId: Org.ID, dailyCapUsd: String?, markupBps: Int
	) async throws -> SetOrgCapsResponse {
		let body: JSONValue = [
			"dailyCapUsd": dailyCapUsd.map(JSONValue.string) ?? .null,
			"markupBps": .number(Double(markupBps)),
		]
		return try await call(
			SetOrgCapsResponse.self, "admin/orgs/\(escape(orgId))/caps", method: "PATCH",
			body: try JSONEncoder().encode(body))
	}

	public func setOrgSuspended(orgId: Org.ID, suspended: Bool) async throws -> SetOrgSuspendedResponse {
		let body: JSONValue = ["suspended": .bool(suspended)]
		return try await call(
			SetOrgSuspendedResponse.self, "admin/orgs/\(escape(orgId))/status", method: "PATCH",
			body: try JSONEncoder().encode(body))
	}

	public func setOrgVoice(orgId: Org.ID, enabled: Bool) async throws -> SetOrgVoiceResponse {
		let body: JSONValue = ["enabled": .bool(enabled)]
		return try await call(
			SetOrgVoiceResponse.self, "admin/orgs/\(escape(orgId))/voice", method: "PATCH",
			body: try JSONEncoder().encode(body))
	}

	// MARK: - Internals

	private func escape(_ segment: String) -> String {
		segment.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))) ?? segment
	}

	private func get<T: Decodable>(_ type: T.Type, _ path: String) async throws -> T {
		try await call(type, path, method: "GET")
	}

	private func call<T: Decodable>(_ type: T.Type, _ path: String, method: String, body: Data? = nil, timeout: TimeInterval = 60) async throws -> T {
		let (data, response) = try await send(path, method: method, body: body, timeout: timeout)
		guard (200..<300).contains(response.statusCode) else { throw Self.apiError(data, response) }
		return try JSONDecoder().decode(T.self, from: data)
	}

	/// Sends an API request, refreshing a stale token before it and retrying once after a 401.
	private func send(_ path: String, method: String, body: Data? = nil, timeout: TimeInterval = 60) async throws -> (Data, HTTPURLResponse) {
		try await sendAuthorized { token in
			apiRequest(path, method: method, token: token, body: body, timeout: timeout)
		}
	}

	private func sendAuthorized(_ buildRequest: (String) -> URLRequest) async throws -> (Data, HTTPURLResponse) {
		var tokens = try await validTokens()
		var (data, response) = try await transport.send(buildRequest(tokens.accessToken))
		if response.statusCode == 401 {
			tokens = try await refresh(from: tokens)
			(data, response) = try await transport.send(buildRequest(tokens.accessToken))
		}
		return (data, response)
	}

	private func apiRequest(_ path: String, method: String, token: String, body: Data? = nil, timeout: TimeInterval = 60) -> URLRequest {
		var request = URLRequest(url: URL(string: "api/v1/\(path)", relativeTo: baseURL.appending(path: "/"))!.absoluteURL)
		request.httpMethod = method
		request.timeoutInterval = timeout
		request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
		request.setValue("application/json", forHTTPHeaderField: "Accept")
		if let body {
			request.httpBody = body
			request.setValue("application/json", forHTTPHeaderField: "Content-Type")
		}
		return request
	}

	private func validTokens() async throws -> TokenSet {
		guard let tokens = try store.load() else {
			onSessionInvalidated?()
			throw SignInError.notSignedIn
		}
		return tokens.isStale() ? try await refresh(from: tokens) : tokens
	}

	/// One refresh at a time; concurrent callers share it.
	private func refresh(from tokens: TokenSet) async throws -> TokenSet {
		if let refreshing { return try await refreshing.value }
		guard let refreshToken = tokens.refreshToken else {
			try? store.clear()
			onSessionInvalidated?()
			throw SignInError.notSignedIn
		}
		let task = Task { try await tokenRequest(flow.refreshRequest(refreshToken: refreshToken)) }
		refreshing = task
		defer { refreshing = nil }
		do {
			let renewed = try await task.value
			try store.save(renewed)
			return renewed
		} catch let error as SignInError {
			// The refresh token was refused: the sign-in is over.
			try? store.clear()
			onSessionInvalidated?()
			throw error == .notSignedIn ? error : SignInError.notSignedIn
		}
	}

	private func tokenRequest(_ request: URLRequest) async throws -> TokenSet {
		let (data, response) = try await transport.send(request)
		guard response.statusCode == 200 else {
			// Server errors, timeouts, and rate limits are not refusals: keep the sign-in and let the caller retry.
			if response.statusCode >= 500 || response.statusCode == 408 || response.statusCode == 429 {
				throw Self.apiError(data, response)
			}
			struct OAuthErrorBody: Decodable { let error: String }
			let reason = (try? JSONDecoder().decode(OAuthErrorBody.self, from: data))?.error ?? "HTTP \(response.statusCode)"
			throw SignInError.tokenRequestFailed(reason)
		}
		return try OAuthFlow.tokens(from: data)
	}

	private static func apiError(_ data: Data, _ response: HTTPURLResponse) -> APIError {
		let body = try? JSONDecoder().decode(APIErrorBody.self, from: data)
		return .server(
			status: response.statusCode,
			error: body?.error ?? "HTTP_\(response.statusCode)",
			message: body?.message ?? HTTPURLResponse.localizedString(forStatusCode: response.statusCode)
		)
	}
}

private struct ReportMessageRequest: Encodable, Sendable {
	let messageId: String
	let conversationId: String
	let reason: String
	let details: String?
}
