import Foundation

extension StubHareClient {
	// MARK: - Agents & Skills

	public func agents(orgId: Org.ID) async throws -> [Agent] {
		let created = (createdAgentsByOrg[orgId] ?? []).filter { !deletedAgentIDs.contains($0.id) }
		let base = (Self.sampleAgents[orgId] ?? []).filter { !deletedAgentIDs.contains($0.id) }
		return (created + base).map { agent in
			guard pausedAgentIDs.contains(agent.id) else { return agent }
			return Agent(
				id: agent.id, name: agent.name, templateId: agent.templateId, status: .suspended,
				createdAt: agent.createdAt, modelId: agent.modelId, timezone: agent.timezone)
		}
	}

	public func agentOptions(orgId: Org.ID) async throws -> AgentOptions {
		Self.sampleAgentOptions
	}

	public func createAgent(
		orgId: Org.ID, templateId: String, name: String, modelId: String
	) async throws -> CreateAgentResponse {
		let id = "agent_created_\(nextAgentNumber)"
		nextAgentNumber += 1
		let agent = Agent(
			id: id, name: name, templateId: templateId, status: .active, createdAt: stubTimestamp,
			modelId: modelId)
		createdAgentsByOrg[orgId, default: []].insert(agent, at: 0)
		return CreateAgentResponse(id: id)
	}

	public func setAgentPaused(
		orgId: Org.ID, agentId: Agent.ID, paused: Bool
	) async throws -> SetAgentPausedResponse {
		if paused {
			pausedAgentIDs.insert(agentId)
		} else {
			pausedAgentIDs.remove(agentId)
		}
		return SetAgentPausedResponse(paused: paused)
	}

	public func deleteAgent(orgId: Org.ID, agentId: Agent.ID) async throws -> DeleteAgentResponse {
		createdAgentsByOrg[orgId]?.removeAll { $0.id == agentId }
		deletedAgentIDs.insert(agentId)
		pausedAgentIDs.remove(agentId)
		return DeleteAgentResponse(deleted: true, id: agentId)
	}

	public func listAgentSkills(orgId: Org.ID, agentId: Agent.ID) async throws -> [AgentSkill] {
		(skillsByAgent[agentId] ?? []).filter { $0.status == .active }
	}

	public func saveAgentSkill(
		orgId: Org.ID, agentId: Agent.ID, slug: String, input: AgentSkillInput
	) async throws -> SaveAgentSkillResponse {
		let normalized = Self.normalizeSkillSlug(slug)
		let title = input.title.trimmingCharacters(in: .whitespacesAndNewlines)
		let description = input.description.trimmingCharacters(in: .whitespacesAndNewlines)
		let body = input.body.trimmingCharacters(in: .whitespacesAndNewlines)
		var list = skillsByAgent[agentId] ?? []
		if let index = list.firstIndex(where: { $0.slug == normalized }) {
			let existing = list[index]
			let skill = AgentSkill(
				id: existing.id, agentId: agentId, slug: normalized, title: title, description: description,
				body: body, status: .active, authoredBy: .user, lastUsedAt: existing.lastUsedAt,
				archivedAt: nil, createdAt: existing.createdAt, updatedAt: stubTimestamp)
			list[index] = skill
			skillsByAgent[agentId] = list
			return SaveAgentSkillResponse(skill: skill, created: false, reactivated: existing.status == .archived)
		}
		let id = "skill_stub_\(nextSkillNumber)"
		nextSkillNumber += 1
		let skill = AgentSkill(
			id: id, agentId: agentId, slug: normalized, title: title, description: description,
			body: body, status: .active, authoredBy: .user, createdAt: stubTimestamp,
			updatedAt: stubTimestamp)
		list.append(skill)
		skillsByAgent[agentId] = list
		return SaveAgentSkillResponse(skill: skill, created: true, reactivated: false)
	}

	public func deleteAgentSkill(
		orgId: Org.ID, agentId: Agent.ID, slug: String
	) async throws -> DeleteAgentSkillResponse {
		let normalized = Self.normalizeSkillSlug(slug)
		var list = skillsByAgent[agentId] ?? []
		guard let index = list.firstIndex(where: { $0.slug == normalized }) else {
			return DeleteAgentSkillResponse(archived: false, slug: normalized)
		}
		let existing = list[index]
		list[index] = AgentSkill(
			id: existing.id, agentId: existing.agentId, slug: existing.slug, command: existing.command,
			title: existing.title, description: existing.description, body: existing.body,
			status: .archived, authoredBy: existing.authoredBy, lastUsedAt: existing.lastUsedAt,
			archivedAt: stubTimestamp, createdAt: existing.createdAt, updatedAt: stubTimestamp)
		skillsByAgent[agentId] = list
		return DeleteAgentSkillResponse(archived: true, slug: normalized)
	}

	private static func normalizeSkillSlug(_ raw: String) -> String {
		var bytes: [UInt8] = []
		bytes.reserveCapacity(raw.utf8.count)
		var needsHyphen = false
		for byte in raw.utf8 {
			let lower: UInt8
			if (byte >= 0x61 && byte <= 0x7A) || (byte >= 0x30 && byte <= 0x39) {
				lower = byte
			} else if byte >= 0x41 && byte <= 0x5A {
				lower = byte + 0x20
			} else {
				needsHyphen = true
				continue
			}
			if needsHyphen, !bytes.isEmpty {
				bytes.append(0x2D)
			}
			needsHyphen = false
			bytes.append(lower)
		}
		return String(decoding: bytes, as: UTF8.self)
	}

	// MARK: - Export & Import

	public func exportAgent(
		orgId: Org.ID, agentId: Agent.ID
	) async throws -> AgentExportResponse {
		let read = try await agentDefinition(orgId: orgId, agentId: agentId)
		let summary = Self.previewSummary(from: read.definition)
		let droppedSubAgents = read.definition["subAgents"]?["agents"]?.array?.count ?? 0
		let droppedWorkflowAgents = (read.definition["workflows"]?.array ?? []).reduce(0) { count, workflow in
			let steps = workflow["steps"]?.array ?? []
			return count
				+ steps.filter { step in
					step["type"]?.string == "agent" && step["agentId"] != nil
				}.count
		}
		return AgentExportResponse(
			exportedAt: stubTimestamp, definition: read.definition,
			capabilities: summary.capabilities, droppedSubAgents: droppedSubAgents,
			droppedWorkflowAgents: droppedWorkflowAgents, preview: summary)
	}

	public func previewImport(
		orgId: Org.ID, definition: JSONValue
	) async throws -> AgentImportPreviewResponse {
		let resolved = try Self.unwrapImportDefinition(definition)
		let summary = Self.previewSummary(from: resolved)
		return AgentImportPreviewResponse(
			definition: resolved, notices: [], capabilities: summary.capabilities, preview: summary)
	}

	public func importAgent(
		orgId: Org.ID, definition: JSONValue
	) async throws -> AgentImportResponse {
		let preview = try await previewImport(orgId: orgId, definition: definition)
		let id = "agent_imported_\(nextAgentNumber)"
		nextAgentNumber += 1
		let agent = Agent(
			id: id, name: preview.preview.name, templateId: "imported", status: .active,
			createdAt: stubTimestamp, modelId: preview.preview.model.id)
		createdAgentsByOrg[orgId, default: []].insert(agent, at: 0)
		return AgentImportResponse(
			id: id, definition: preview.definition, notices: preview.notices,
			capabilities: preview.capabilities, preview: preview.preview)
	}

	private static func unwrapImportDefinition(_ input: JSONValue) throws -> JSONValue {
		guard input.object != nil else {
			throw APIError.server(
				status: 400, error: "BAD_REQUEST",
				message: "Import a JSON file with an agent definition.")
		}
		if input["format"] != nil || input["exportedAt"] != nil {
			guard input["format"]?.string == AgentExportFormat.identifier else {
				throw APIError.server(
					status: 400, error: "BAD_REQUEST",
					message: "Not a hare agent export: format: invalid.")
			}
			guard input["version"]?.number == Double(AgentExportFormat.version) else {
				throw APIError.server(
					status: 400, error: "BAD_REQUEST",
					message: "Not a hare agent export: version: invalid.")
			}
			guard let definition = input["definition"], definition.object != nil else {
				throw APIError.server(
					status: 400, error: "BAD_REQUEST",
					message: "Exported definition is invalid.")
			}
			return definition
		}
		return input
	}

	private static func previewSummary(from definition: JSONValue) -> AgentImportPreviewSummary {
		let model = definition["model"]
		let modelID = model?["id"]?.string ?? ""
		let fallbackID = model?["fallbackId"]?.string ?? modelID
		let effort = model?["reasoningEffort"]?.string ?? "provider-default"
		let voice = definition["voice"]
		let tts = voice?["tts"]
		let stt = voice?["stt"]
		let enabled = voice?["enabled"]?.bool ?? false

		let toolFlags: [(String, String)] = [
			("toolSearch", "tool-search"),
			("webSearch", "web-search"),
			("webFetch", "web-fetch"),
			("reminders", "reminders"),
			("historySearch", "history-search"),
			("workspace", "workspace"),
			("codeExecution", "code-execution"),
			("browser", "browser"),
		]
		let tools = definition["tools"]
		let toolNames = toolFlags.compactMap { pair in
			tools?[pair.0]?.bool == true ? pair.1 : nil
		}
		let mcpServers = (definition["mcp"]?["servers"]?.array ?? []).compactMap { server -> AgentImportPreviewSummary.McpServer? in
			guard let name = server["name"]?.string, let url = server["url"]?.string else { return nil }
			return AgentImportPreviewSummary.McpServer(
				name: name, url: url, approval: server["approval"]?.string ?? "auto")
		}
		var capabilities = ["chat"]
		if tools?["webSearch"]?.bool == true || tools?["webFetch"]?.bool == true {
			capabilities.append("web")
		}
		if tools?["reminders"]?.bool == true { capabilities.append("reminders") }
		if tools?["workspace"]?.bool == true { capabilities.append("workspace") }
		if tools?["codeExecution"]?.bool == true { capabilities.append("code") }
		if tools?["browser"]?.bool == true { capabilities.append("browser") }
		if !mcpServers.isEmpty { capabilities.append("mcp-client") }
		if enabled { capabilities.append("voice") }
		if definition["workflows"]?.array?.isEmpty == false { capabilities.append("workflows") }

		return AgentImportPreviewSummary(
			name: definition["name"]?.string ?? "Agent",
			model: .init(id: modelID, fallbackId: fallbackID, reasoningEffort: effort),
			voice: .init(
				enabled: enabled, ttsModel: tts?["model"]?.string ?? "",
				sttModel: stt?["model"]?.string ?? "", speaker: tts?["speaker"]?.string ?? ""),
			tools: toolNames, mcpServers: mcpServers, capabilities: capabilities)
	}

	// MARK: - Workflows & Webhooks

	public func listWorkflowRuns(
		orgId: Org.ID, agentId: Agent.ID, limit: Int = 20
	) async throws -> [WorkflowRunSummary] {
		let runs = workflowRunsByAgent[agentId] ?? []
		return Array(runs.prefix(max(1, limit)).map(\.summary))
	}

	public func getWorkflowRun(
		orgId: Org.ID, agentId: Agent.ID, runId: String
	) async throws -> WorkflowRunDetail {
		guard let run = (workflowRunsByAgent[agentId] ?? []).first(where: { $0.runId == runId }) else {
			throw APIError.server(status: 404, error: "NOT_FOUND", message: "Workflow run not found.")
		}
		return run
	}

	public func startWorkflowRun(
		orgId: Org.ID, agentId: Agent.ID, workflow: String, input: String, idempotencyKey: String? = nil
	) async throws -> WorkflowRunDetail {
		let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
		let run = WorkflowRunDetail(
			runId: "wfr_stub_\(nextWorkflowRunNumber)",
			agentId: agentId,
			workflow: workflow,
			trigger: .api,
			status: .waiting,
			costMicroUsd: 0,
			createdAt: nowMs,
			input: input,
			steps: [
				WorkflowStepRun(
					id: "draft",
					type: .agent,
					status: .completed,
					text: "Processed input: \(input)",
					startedAt: nowMs,
					endedAt: nowMs + 500),
				WorkflowStepRun(
					id: "approve",
					type: .approval,
					status: .waiting,
					text: "Approve continuing workflow \(workflow)?",
					startedAt: nowMs + 500),
			])
		nextWorkflowRunNumber += 1
		var list = workflowRunsByAgent[agentId] ?? []
		list.insert(run, at: 0)
		workflowRunsByAgent[agentId] = list
		return run
	}

	public func cancelWorkflowRun(
		orgId: Org.ID, agentId: Agent.ID, runId: String
	) async throws -> WorkflowRunDetail {
		var list = workflowRunsByAgent[agentId] ?? []
		guard let index = list.firstIndex(where: { $0.runId == runId }) else {
			throw APIError.server(status: 404, error: "NOT_FOUND", message: "Workflow run not found.")
		}
		let existing = list[index]
		let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
		let updatedSteps = existing.steps.map { step in
			step.status == .pending || step.status == .running || step.status == .waiting
				? WorkflowStepRun(
					id: step.id, type: step.type, status: .cancelled, text: step.text,
					output: step.output, error: step.error, costMicroUsd: step.costMicroUsd,
					startedAt: step.startedAt, endedAt: nowMs)
				: step
		}
		let updated = WorkflowRunDetail(
			runId: existing.runId, agentId: existing.agentId, workflow: existing.workflow,
			trigger: existing.trigger, status: .cancelled, error: existing.error,
			costMicroUsd: existing.costMicroUsd, createdAt: existing.createdAt, endedAt: nowMs,
			input: existing.input, steps: updatedSteps)
		list[index] = updated
		workflowRunsByAgent[agentId] = list
		return updated
	}

	public func decideWorkflowApproval(
		orgId: Org.ID, agentId: Agent.ID, runId: String, stepId: String, approved: Bool, reason: String? = nil
	) async throws -> WorkflowRunDetail {
		var list = workflowRunsByAgent[agentId] ?? []
		guard let index = list.firstIndex(where: { $0.runId == runId }) else {
			throw APIError.server(status: 404, error: "NOT_FOUND", message: "Workflow run not found.")
		}
		let existing = list[index]
		let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
		let trimmedReason = reason?.trimmingCharacters(in: .whitespacesAndNewlines)
		let updatedSteps = existing.steps.map { step -> WorkflowStepRun in
			if step.id == stepId {
				return WorkflowStepRun(
					id: step.id, type: step.type, status: approved ? .completed : .failed,
					text: step.text, output: step.output,
					error: approved ? nil : (trimmedReason?.isEmpty == false ? trimmedReason : "Rejected"),
					costMicroUsd: step.costMicroUsd, startedAt: step.startedAt, endedAt: nowMs)
			}
			if step.status == .pending {
				return WorkflowStepRun(
					id: step.id, type: step.type, status: approved ? .completed : .skipped,
					text: approved ? "Completed after approval." : nil,
					output: step.output, error: step.error, costMicroUsd: step.costMicroUsd,
					startedAt: approved ? nowMs : nil, endedAt: nowMs)
			}
			return step
		}
		let updated = WorkflowRunDetail(
			runId: existing.runId, agentId: existing.agentId, workflow: existing.workflow,
			trigger: existing.trigger, status: approved ? .completed : .failed,
			error: approved ? nil : (trimmedReason?.isEmpty == false ? trimmedReason : "Rejected"),
			costMicroUsd: existing.costMicroUsd, createdAt: existing.createdAt, endedAt: nowMs,
			input: existing.input, steps: updatedSteps)
		list[index] = updated
		workflowRunsByAgent[agentId] = list
		return updated
	}

	public func getAgentWebhook(orgId: Org.ID, agentId: Agent.ID) async throws -> AgentWebhook {
		guard let webhook = webhooksByAgent[agentId], webhook.configured else { return .unconfigured }
		return webhook
	}

	public func createOrRotateAgentWebhook(
		orgId: Org.ID, agentId: Agent.ID
	) async throws -> AgentWebhookCreated {
		let existing = webhooksByAgent[agentId]
		let endpointID: String
		if let currentID = existing?.endpointId, existing?.configured == true {
			endpointID = currentID
		} else {
			endpointID = "wh_stub_\(nextWebhookNumber)"
			nextWebhookNumber += 1
		}
		let endpoint = AgentWebhook(
			configured: true,
			endpointId: endpointID,
			url: "https://hare.example/hooks/agents/\(agentId)/\(endpointID)",
			enabled: existing?.enabled ?? true,
			targetUserId: existing?.targetUserId ?? "user_stub",
			createdAt: existing?.createdAt ?? stubTimestamp,
			updatedAt: stubTimestamp,
			lastReceivedAt: existing?.lastReceivedAt,
			lastStatus: existing?.lastStatus)
		webhooksByAgent[agentId] = endpoint
		let secret = "whsec_stub_\(nextWebhookSecretNumber)"
		nextWebhookSecretNumber += 1
		return AgentWebhookCreated(endpoint: endpoint, secret: secret)
	}

	public func setAgentWebhookEnabled(
		orgId: Org.ID, agentId: Agent.ID, enabled: Bool
	) async throws -> AgentWebhook {
		guard let existing = webhooksByAgent[agentId], existing.configured else {
			throw APIError.server(status: 404, error: "NOT_FOUND", message: "Webhook endpoint not found.")
		}
		let updated = existing.settingEnabled(enabled)
		webhooksByAgent[agentId] = updated
		return updated
	}

	public func deleteAgentWebhook(
		orgId: Org.ID, agentId: Agent.ID
	) async throws -> DeleteAgentWebhookResponse {
		let deleted = webhooksByAgent.removeValue(forKey: agentId)?.configured == true
		return DeleteAgentWebhookResponse(deleted: deleted)
	}

	// MARK: - Activity, Sockets, Catalog, Settings & Files

	public func activity(orgId: Org.ID, days: Int) async throws -> Activity {
		switch stubActivity {
		case .unsupported: throw APIError.server(status: 404, error: "NOT_FOUND", message: "Not found.")
		case .sample where orgId == Self.sampleOrgs[0].id: .sample()
		case .sample, .empty: Activity(days: days)
		}
	}

	public func connectToken(orgId: Org.ID, agentId: Agent.ID) async throws -> ConnectToken {
		ConnectToken(token: "stub", agent: "hare-chat", name: "\(agentId).stub")
	}

	public func openChat(orgId: Org.ID, agentId: Agent.ID) async throws -> any ChatSocket {
		StubChatSocket(
			mcpServers: mcpServers, firstReplyFails: firstReplyFails, repliesSlowly: repliesSlowly, thread: thread,
			olderThread: olderThread, initialFrames: initialFrames)
	}

	public func openVoice(orgId: Org.ID, agentId: Agent.ID) async throws -> any VoiceSocket {
		throw URLError(.unsupportedURL)
	}

	public func catalog(_ kind: CatalogKind) async throws -> [CatalogModel] {
		Self.sampleCatalog[kind] ?? []
	}

	public func mcpCatalog(query: String? = nil, limit: Int = 24) async throws -> McpCatalogResponse {
		let trimmed = query?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
		let filtered = trimmed.isEmpty
			? Self.sampleMcpCatalogEntries
			: Self.sampleMcpCatalogEntries.filter {
				"\($0.id) \($0.name) \($0.title) \($0.description)".lowercased().contains(trimmed)
			}
		return McpCatalogResponse(entries: Array(filtered.prefix(limit)), degraded: false)
	}

	/// The definition schema to build the form from; empty (every row read-only) unless one is given.
	public func definitionSchema() async throws -> JSONValue { schema }

	public func agentDefinition(orgId: Org.ID, agentId: Agent.ID) async throws -> AgentDefinitionResponse {
		let agent = Self.sampleAgents[orgId]?.first { $0.id == agentId }
		let (version, definition) = versions[agentId] ?? (1, [
			"schema": "hare.agent/v1", "host": "chat", "name": .string(agent?.name ?? agentId), "description": "",
			"persona": [
				"style": mascot == nil ? "orb" : "mascot", "mascot": .string(mascot?.shape ?? "auto"), "color": "auto",
				"finish": .string(mascot?.finish ?? "flat"), "mascotColor": "persona", "eyeColor": "default", "mood": "neutral", "expression": "idle", "depth": 6,
				"followPointer": false,
			],
			"model": [
				"id": .string(agent?.modelId ?? "@cf/moonshotai/kimi-k2.6"), "fallbackId": "@cf/google/gemma-4-26b-a4b-it",
				"reasoningEffort": "provider-default", "requestTimeoutMs": 60000, "sessionAffinity": true,
				"sampling": ["temperature": 0.7],
			],
			"instructions": "You are a helpful assistant.",
			"memory": ["enabled": true, "maxTokens": 4000],
			"tools": ["toolSearch": true, "webSearch": true, "webFetch": true, "reminders": true, "historySearch": true,
				"workspace": false, "maxResultChars": 8000],
			"voice": [
				"tts": ["model": "@cf/deepgram/aura-1", "speaker": "asteria"], "stt": ["model": "@cf/deepgram/flux"],
			],
			"limits": ["dailyCapUsd": 5], "timezone": "UTC", "mcp": ["servers": []],
		])
		let canEdit = Self.sampleOrgs.first { $0.id == orgId }?.role != .member
		return AgentDefinitionResponse(
			agent: .init(id: agentId, name: agent?.name ?? agentId, version: version), canEdit: canEdit,
			definition: definition, sent: .init(model: "low", fallback: "provider-default"))
	}

	/// A small spec in the hare catalog's shape, over the stub definition, for previews and tests.
	public func settingsSpec(orgId: Org.ID, agentId: Agent.ID) async throws -> SettingsSpecResponse {
		let read = try await agentDefinition(orgId: orgId, agentId: agentId)
		func field(_ type: String, _ path: String, _ label: String, _ extra: [String: JSONValue] = [:]) -> JSONValue {
			var props: [String: JSONValue] = [
				"label": .string(label), "hint": .null, "disabled": .bool(!read.canEdit),
				"value": ["$bindState": .string("/definition/" + path.replacingOccurrences(of: ".", with: "/"))],
			]
			props.merge(extra) { $1 }
			return ["type": .string(type), "props": .object(props)]
		}
		let chat: [JSONValue] = (Self.sampleCatalog[.chat] ?? []).map {
			["value": .string($0.id), "label": .string($0.label), "detail": .string(Price.chat($0))]
		}
		let custom: JSONValue = [
			"label": "Custom Model", "placeholder": "provider/model", "hint": "Runs on your organization's own key.",
		]
		let speech: [JSONValue] = [
			["value": "@cf/deepgram/aura-1", "label": "aura-1", "detail": .null],
			["value": "openai/tts-1", "label": "tts-1", "detail": "Runs on your organization's own OpenAI key"],
		]
		let transcription: [JSONValue] = [
			["value": "@cf/deepgram/flux", "label": "flux", "detail": .null],
			["value": "openai/whisper-1", "label": "whisper-1", "detail": "Needs an active OpenAI key for this organization"],
		]
		let mascots: [JSONValue] = (["auto"] + PersonaMascot.automaticShapes).map {
			["value": .string($0), "label": .string($0.capitalized), "detail": .null]
		}
		let speakers: JSONValue = [
			"path": "/definition/voice/tts/model",
			"options": [
				"@cf/deepgram/aura-1": [["value": "asteria", "label": "asteria"], ["value": "luna", "label": "luna"]],
				"openai/tts-1": [["value": "alloy", "label": "alloy"], ["value": "nova", "label": "nova"]],
			],
		]
		let speakerResets: JSONValue = [
			"path": "/definition/voice/tts/speaker",
			"options": ["@cf/deepgram/aura-1": ["asteria", "luna"], "openai/tts-1": ["alloy", "nova"]],
		]
		let serverFields: [JSONValue] = [
			["key": "name", "label": "Name", "kind": "text"],
			["key": "url", "label": "Url", "kind": "text"],
			["key": "transport", "label": "Transport", "kind": "choice", "options": ["auto", "sse", "streamable-http"]],
		]
		let servers = field("ListEditor", "mcp.servers", "Servers", ["maxItems": 10, "itemFields": .array(serverFields)])
		// The web's `showWhen`: a mascot's fields go while the orb is chosen.
		func mascotOnly(_ element: JSONValue) -> JSONValue {
			var element = element
			element["visible"] = ["$state": "/definition/persona/style", "eq": "mascot"]
			return element
		}
		func orbOnly(_ element: JSONValue) -> JSONValue {
			var element = element
			element["visible"] = ["$state": "/definition/persona/style", "neq": "mascot"]
			return element
		}
		let spec: JSONValue = [
			"root": "settings",
			"elements": [
				"settings": ["type": "Form", "props": ["title": "Settings", "canEdit": .bool(read.canEdit),
					"pages": [["id": "page-model", "title": "Model"], ["id": "page-chat", "title": "Chat"],
						["id": "page-tools", "title": "Tools"], ["id": "page-voice", "title": "Voice"],
						["id": "page-mcp", "title": "MCP"]]],
					"children": ["page-model", "page-chat", "page-tools", "page-voice", "page-mcp"]],
				"page-model": ["type": "Page", "props": ["title": "Model"],
					"children": ["section-model-0", "section-model-1", "section-model-2"]],
				"section-model-0": ["type": "Section", "props": ["title": "Model", "footer": "Priced from the live catalog."],
					"children": ["model.id", "model.requestTimeoutMs", "model.sessionAffinity"]],
				"model.id": field("Picker", "model.id", "Chat model", ["options": .array(chat), "custom": custom]),
				"model.requestTimeoutMs": field("Stepper", "model.requestTimeoutMs", "Request timeout (seconds)",
					["min": 1000, "max": 300_000, "step": 5, "scale": 1000, "integer": true]),
				"model.sessionAffinity": field("Toggle", "model.sessionAffinity", "Session affinity"),
				"section-model-1": ["type": "Section", "props": ["title": "Sampling", "footer": "Applies from the next turn."],
					"children": ["model.sampling.temperature"]],
				"model.sampling.temperature": field("Stepper", "model.sampling.temperature", "Temperature",
					["min": 0, "max": 2, "step": 0.1, "scale": 1, "integer": false]),
				"section-model-2": ["type": "Section", "props": ["title": "Agent", "footer": .null],
					"children": ["name", "description", "persona.style", "persona.mascot", "persona.finish", "persona.mascotColor",
						"persona.color", "persona.eyeColor", "persona.mood", "persona.expression", "persona.depth",
						"persona.followPointer"]],
				"persona.style": field("Picker", "persona.style", "Avatar", ["options": [
					["value": "orb", "label": "Orb", "detail": .null], ["value": "mascot", "label": "Mascot", "detail": .null],
				]]),
				"persona.mascot": mascotOnly(field("Picker", "persona.mascot", "Mascot",
					["options": .array(mascots), "searchable": true])),
				"persona.finish": mascotOnly(field("Picker", "persona.finish", "Mascot finish", ["options": [
					["value": "flat", "label": "Flat"], ["value": "fluffy", "label": "Fluffy"], ["value": "clay", "label": "Clay"],
					["value": "chrome", "label": "Chrome"],
				]])),
				"persona.mascotColor": mascotOnly(field("Picker", "persona.mascotColor", "Mascot colour",
					["options": [["value": "persona", "label": "Agent colour"], ["value": "own", "label": "The shape's own"]],
						"customColor": true])),
				"persona.color": orbOnly(field("Picker", "persona.color", "Persona colour", ["options": [
					["value": "auto", "label": "Automatic"], ["value": "amber", "label": "Amber"],
				]])),
				"persona.eyeColor": mascotOnly(field("Picker", "persona.eyeColor", "Eye colour",
					["options": [["value": "default", "label": "Near black"]], "customColor": true])),
				"persona.mood": mascotOnly(field("Picker", "persona.mood", "Mascot mood", ["options": [
					["value": "neutral", "label": "Neutral"], ["value": "happy", "label": "Happy"],
				]])),
				"persona.expression": mascotOnly(field("Picker", "persona.expression", "Resting expression",
					["options": [["value": "idle", "label": "Idle"], ["value": "love", "label": "Love"]], "searchable": true])),
				"persona.depth": mascotOnly(field("Stepper", "persona.depth", "Mascot depth",
					["min": 0, "max": 14, "step": 1, "scale": 1, "integer": true])),
				"persona.followPointer": mascotOnly(field("Toggle", "persona.followPointer", "Eyes follow the pointer")),
				"name": field("TextField", "name", "Name", ["multiline": false]),
				"description": field("TextField", "description", "Description", ["multiline": true]),
				"page-chat": ["type": "Page", "props": ["title": "Chat"], "children": ["section-chat-0"]],
				"section-chat-0": ["type": "Section", "props": ["title": "Instructions", "footer": .null],
					"children": ["instructions", "memory.enabled"]],
				"instructions": field("TextField", "instructions", "Standing instructions", ["multiline": true]),
				"memory.enabled": field("Toggle", "memory.enabled", "Memory"),
				"page-tools": ["type": "Page", "props": ["title": "Tools"], "children": ["section-tools-0"]],
				"section-tools-0": ["type": "Section", "props": ["title": "Tools", "footer": .null],
					"children": ["tools.webSearch", "tools.future"]],
				"tools.webSearch": field("Toggle", "tools.webSearch", "Web search"),
				"tools.future": ["type": "FutureWidget", "props": ["label": "Something newer"]],
				"page-voice": ["type": "Page", "props": ["title": "Voice"], "children": ["section-voice-0"]],
				"section-voice-0": ["type": "Section", "props": ["title": "Voice", "footer": .null],
					"children": ["voice.tts.model", "voice.tts.speaker", "voice.stt.model"]],
				"voice.tts.model": field("Picker", "voice.tts.model", "Text to speech",
					["options": .array(speech), "custom": custom, "resets": speakerResets]),
				"voice.tts.speaker": field("Picker", "voice.tts.speaker", "Speaker",
					["options": [], "optionsBy": speakers, "textWhenUnlisted": true]),
				"voice.stt.model": field("Picker", "voice.stt.model", "Speech to text",
					["options": .array(transcription), "custom": custom]),
				"page-mcp": ["type": "Page", "props": ["title": "MCP"], "children": ["section-mcp-0"]],
				"section-mcp-0": ["type": "Section", "props": ["title": "MCP servers", "footer": .null],
					"children": ["mcp.servers"]],
				"mcp.servers": servers,
			],
			"state": ["definition": read.definition],
		]
		return SettingsSpecResponse(
			agent: .init(id: agentId, name: read.agent.name, versionNumber: read.agent.versionNumber), canEdit: read.canEdit,
			spec: spec)
	}

	public func saveVersion(orgId: Org.ID, agentId: Agent.ID, definition: JSONValue) async throws -> SaveVersionResponse {
		let next = (versions[agentId]?.0 ?? 1) + 1
		versions[agentId] = (next, definition)
		return SaveVersionResponse(versionId: "v\(next)", versionNumber: next)
	}

	public func reportMessage(
		conversationId: Agent.ID, messageId: String, reason: String, details: String?
	) async throws -> ReportMessageResponse {
		ReportMessageResponse(
			id: "report_stub", status: "open", messageId: messageId, conversationId: conversationId,
			createdAt: "2026-12-21T00:00:00.000Z")
	}

	public func uploadFile(
		orgId: Org.ID, agentId: Agent.ID, filename: String, mediaType: String, data: Data
	) async throws -> UploadedFile {
		let id = "file_\(UUID().uuidString.lowercased())"
		let safeName = AttachmentLimits.sanitizeFilename(filename, mediaType: mediaType)
		let url = "data:\(mediaType);base64,\(data.base64EncodedString())"
		return UploadedFile(
			id: id, filename: safeName, mediaType: mediaType, size: data.count, url: url,
			workspacePath: "/workspace/uploads/\(id)/\(safeName)", createdAt: "2026-12-27T00:00:00.000Z")
	}

	public func downloadFile(url: URL) async throws -> (data: Data, contentType: String?) {
		if let decoded = AttachmentLimits.decodeDataURL(url.absoluteString) {
			return (decoded.data, decoded.mediaType)
		}
		// Bench: with -XFail, a picture's first download fails.
		if UserDefaults.standard.bool(forKey: "XFail"), !((try? String(contentsOfFile: "/Users/Shared/harelogs/downloads.log", encoding: .utf8)) ?? "").contains(url.lastPathComponent + "\n") {
			if let log = fopen("/Users/Shared/harelogs/downloads.log", "a") { fputs("\(url.lastPathComponent)\n", log); fclose(log) }
			throw URLError(.notConnectedToInternet)
		}
		if let log = fopen("/Users/Shared/harelogs/downloads.log", "a") { fputs("\(url.lastPathComponent)\n", log); fclose(log) }
		if url.pathExtension == "png" { try? await Task.sleep(for: .seconds(1.5)) }
		if url.pathExtension == "png" { return (Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAZAAAAEsCAIAAABi1XKVAAAC90lEQVR42u3UQQ0AAAjEsNOJEuQgFR2QJlWwx1LTACdEAsCwAAwLMCwAwwIwLMCwAAwLwLAAwwIwLADDAgwLwLAADAswLADDAjAswLAADAvAsADDAjAsAMMCDAvAsAAMCzAsAMMCDEsFwLAADAswLADDAjAswLAADAvAsADDAjAsAMMCDAvAsAAMCzAsAMMCMCzAsAAMC8CwAMMCMCwAwwIMC8CwAAwLMCwAwwIMSwXAsAAMCzAsAMMCMCzAsAAMC8CwAMMCMCwAwwIMC8CwAAwLMCwAwwIwLMCwAAwLwLAAwwIwLADDAgwLwLAADAswLADDAgwLwLAADAswLADDAjAswLAADAvAsADDAjAsAMMCDAvAsAAMCzAsAMMCMCzAsAAMC8CwAMMCMCwAwwIMC8CwAAwLMCwAwwIMC8CwAAwLMCwAwwIwLMCwAAwLwLAAwwIwLADDAgwLwLAADAswLADDAjAswLAADAvAsADDAjAsAMMCDAvAsAAMCzAsAMMCDAvAsAAMCzAsAMMCMCzAsAAMC8CwAMMCMCwAwwIMC8CwAAwLMCwAwwIwLMCwAAwLwLAAwwIwLADDAgwLwLAADAswLADDAgwLwLAADAswLADDAjAswLAADAvAsADDAjAsAMMCDAvAsAAMCzAsAMMCMCzAsAAMC8CwAMMCMCwAwwIMC8CwAAwLMCwAwwIMC8CwAAwLMCwAwwIwLMCwAAwLwLAAwwIwLADDAgwLwLAADAswLADDAjAswLAADAvAsADDAjAsAMMCDAvAsAAMCzAsAMMCDAvAsAAMCzAsAMMCMCzAsAAMC8CwAMMCMCwAwwIMC8CwAAwLMCwAwwIwLMCwAAwLwLAAwwIwLADDAgwLwLAAw5IAMCwAwwIMC8CwAAwLMCwAwwIwLMCwAAwLwLAAwwIwLADDAgwLwLAADAswLADDAjAswLAADAvAsADDAjAsAMMCDAvAsADDUgEwLADDAgwLwLAADAswLADDAjAswLAADAvAsIDPFqt/pSxg/8bMAAAAAElFTkSuQmCC")!, "image/png") }
		return (Data("Sample attachment".utf8), "text/plain")
	}
}
