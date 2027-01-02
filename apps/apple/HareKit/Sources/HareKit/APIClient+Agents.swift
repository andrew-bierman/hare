import Foundation

// MARK: - Agents, Workflows, Webhooks, Chat, Voice, MCP & Files

extension APIClient {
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
			body: try encoder.encode(body))
	}

	public func setAgentPaused(
		orgId: Org.ID, agentId: Agent.ID, paused: Bool
	) async throws -> SetAgentPausedResponse {
		let body: JSONValue = ["paused": .bool(paused)]
		return try await call(
			SetAgentPausedResponse.self, "orgs/\(escape(orgId))/agents/\(escape(agentId))/paused", method: "PUT",
			body: try encoder.encode(body))
	}

	public func archivedAgents(orgId: Org.ID) async throws -> [Agent] {
		try await get(AgentsResponse.self, "orgs/\(escape(orgId))/agents/archived").agents
	}

	public func setAgentArchived(
		orgId: Org.ID, agentId: Agent.ID, archived: Bool
	) async throws -> SetAgentArchivedResponse {
		let body: JSONValue = ["archived": .bool(archived)]
		return try await call(
			SetAgentArchivedResponse.self, "orgs/\(escape(orgId))/agents/\(escape(agentId))/archived", method: "PUT",
			body: try encoder.encode(body))
	}

	public func deleteAgent(orgId: Org.ID, agentId: Agent.ID) async throws -> DeleteAgentResponse {
		try await call(
			DeleteAgentResponse.self, "orgs/\(escape(orgId))/agents/\(escape(agentId))", method: "DELETE")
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
			body: try encoder.encode(input))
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
			method: "POST", body: try encoder.encode(body))
	}

	public func importAgent(
		orgId: Org.ID, definition: JSONValue
	) async throws -> AgentImportResponse {
		let body: JSONValue = ["definition": definition]
		return try await call(
			AgentImportResponse.self, "orgs/\(escape(orgId))/agents/import", method: "POST",
			body: try encoder.encode(body))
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
			body: try encoder.encode(body))
	}

	public func unregisterPushDevice(token: String) async throws -> DeletePushDeviceResponse {
		let payload = ["token": token]
		return try await call(
			DeletePushDeviceResponse.self, "me/push-devices", method: "DELETE",
			body: try encoder.encode(payload))
	}

	public func notificationPreferences() async throws -> NotificationPreferences {
		try await get(NotificationPreferences.self, "me/notification-preferences")
	}

	public func updateNotificationPreferences(
		_ preferences: NotificationPreferences
	) async throws -> NotificationPreferences {
		try await call(
			NotificationPreferences.self, "me/notification-preferences", method: "PUT",
			body: try encoder.encode(preferences))
	}

	public func updateNotificationPreferences(
		_ update: NotificationPreferencesUpdate
	) async throws -> NotificationPreferences {
		try await call(
			NotificationPreferences.self, "me/notification-preferences", method: "PUT",
			body: try encoder.encode(update))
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
			body: try encoder.encode(body))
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
			body: try encoder.encode(body))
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
			body: try encoder.encode(input))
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
		guard response.statusCode == 200 else { throw apiError(data, response) }
		return try decoder.decode([JSONValue].self, from: data)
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
			body: try encoder.encode(JSONValue.object(object)), timeout: 600)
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
			body: try encoder.encode(input))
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
			body: try encoder.encode(body))
	}

	/// Reports a message for moderation review (`POST /api/v1/reports`).
	public func reportMessage(
		conversationId: Agent.ID, messageId: String, reason: String, details: String?
	) async throws -> ReportMessageResponse {
		let body = ReportMessageRequest(
			messageId: messageId, conversationId: conversationId, reason: reason, details: details)
		return try await call(
			ReportMessageResponse.self, "reports", method: "POST", body: try encoder.encode(body))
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
		guard (200..<300).contains(response.statusCode) else { throw apiError(responseData, response) }
		return try decoder.decode(UploadedFile.self, from: responseData)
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
			guard (200..<300).contains(response.statusCode) else { throw apiError(data, response) }
			return (data, response.value(forHTTPHeaderField: "Content-Type"))
		}
		var request = URLRequest(url: url)
		request.httpMethod = "GET"
		request.timeoutInterval = 60
		let (data, response) = try await transport.send(request)
		guard (200..<300).contains(response.statusCode) else { throw apiError(data, response) }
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
}


private struct ReportMessageRequest: Encodable, Sendable {
	let messageId: String
	let conversationId: String
	let reason: String
	let details: String?
}
