import Foundation

// The `/api/v1` response bodies (S0). They mirror `apiV1*` in @hare/definition, published as
// `packages/definition/schema/api-v1.schema.json`; `ContractTests` checks them against that file.

/// A role in an org: owners and admins edit agents, every member chats.
public enum OrgRole: String, Codable, Sendable {
	case owner, admin, member
}

/// `GET /api/v1/me`.
public struct Me: Codable, Hashable, Sendable {
	public struct User: Codable, Hashable, Sendable {
		public let id: String
		public let name: String
		public let email: String
		public let image: String?

		public init(id: String, name: String, email: String, image: String?) {
			self.id = id
			self.name = name
			self.email = email
			self.image = image
		}
	}

	public let user: User
	public let orgs: [Org]
}

/// A Better Auth organization the signed-in user belongs to.
public struct Org: Identifiable, Hashable, Codable, Sendable {
	public let id: String
	public let name: String
	public let slug: String
	public let role: OrgRole

	public init(id: String, name: String, slug: String, role: OrgRole) {
		self.id = id
		self.name = name
		self.slug = slug
		self.role = role
	}
}

/// `GET /api/v1/orgs/{orgId}/agents`.
public struct AgentsResponse: Codable, Hashable, Sendable {
	public let role: OrgRole
	public let agents: [Agent]
}

/// A hosted agent in an org.
public struct Agent: Identifiable, Hashable, Codable, Sendable {
	public enum Status: String, Codable, Sendable {
		case active, suspended
	}

	public let id: String
	public let name: String
	public let templateId: String
	public let status: Status
	/// ISO 8601.
	public let createdAt: String
	/// The chat model of the active version; nil before the first version.
	public let modelId: String?
	/// The active version's IANA timezone (`UTC` until one is set); reminders and "today" use it.
	public let timezone: String

	public init(
		id: String, name: String, templateId: String, status: Status = .active,
		createdAt: String = "2026-12-21T00:00:00.000Z", modelId: String?, timezone: String = "UTC"
	) {
		self.id = id
		self.name = name
		self.templateId = templateId
		self.status = status
		self.createdAt = createdAt
		self.modelId = modelId
		self.timezone = timezone
	}
}

/// `GET /api/v1/orgs/{orgId}/agents/options`: templates, priced chat models, and BYOK chat models
/// offered when creating an agent.
public struct AgentOptions: Codable, Hashable, Sendable {
	public struct Template: Identifiable, Codable, Hashable, Sendable {
		public let id: String
		public let kind: String?
		public let title: String
		public let description: String
		public let category: String
		/// The template's suggested chat model; nil when the template has none.
		public let modelId: String?
		public let recommendedModel: String?

		public init(
			id: String,
			kind: String? = nil,
			title: String,
			description: String,
			category: String,
			modelId: String? = nil,
			recommendedModel: String? = nil
		) {
			self.id = id
			self.kind = kind
			self.title = title
			self.description = description
			self.category = category
			self.modelId = modelId
			self.recommendedModel = recommendedModel
		}
	}

	public struct Model: Identifiable, Codable, Hashable, Sendable {
		/// Integer micro-USD prices per million tokens.
		public struct Price: Codable, Hashable, Sendable {
			public let input: Int
			public let output: Int
			public let cachedInput: Int?

			public init(input: Int, output: Int, cachedInput: Int? = nil) {
				self.input = input
				self.output = output
				self.cachedInput = cachedInput
			}
		}

		public let id: String
		public let label: String
		public let price: Price
		public let contextWindow: Int?

		public init(id: String, label: String, price: Price, contextWindow: Int? = nil) {
			self.id = id
			self.label = label
			self.price = price
			self.contextWindow = contextWindow
		}
	}

	/// A chat model that runs on the organization's own provider key (`hasKey` false until one is saved).
	public struct ByokModel: Identifiable, Codable, Hashable, Sendable {
		public let id: String
		public let label: String
		public let provider: String
		public let hasKey: Bool
		public let speakers: [String]

		public init(id: String, label: String, provider: String, hasKey: Bool, speakers: [String] = []) {
			self.id = id
			self.label = label
			self.provider = provider
			self.hasKey = hasKey
			self.speakers = speakers
		}
	}

	public let templates: [Template]
	public let models: [Model]
	public let byokModels: [ByokModel]

	public init(templates: [Template], models: [Model], byokModels: [ByokModel] = []) {
		self.templates = templates
		self.models = models
		self.byokModels = byokModels
	}
}

/// Body for `POST /api/v1/orgs/{orgId}/agents`.
public struct CreateAgentRequest: Encodable, Hashable, Sendable {
	public let templateId: String
	public let name: String
	public let modelId: String
	/// Creator's IANA timezone; omitted when nil so the server defaults to UTC.
	public let timezone: String?

	public init(templateId: String, name: String, modelId: String, timezone: String? = nil) {
		self.templateId = templateId
		self.name = name
		self.modelId = modelId
		self.timezone = timezone
	}
}

/// `POST /api/v1/orgs/{orgId}/agents`: the new agent's id.
public struct CreateAgentResponse: Codable, Hashable, Sendable {
	public let id: String

	public init(id: String) {
		self.id = id
	}
}

/// `PUT /api/v1/orgs/{orgId}/agents/{agentId}/paused`: whether the agent is now paused.
public struct SetAgentPausedResponse: Codable, Hashable, Sendable {
	public let paused: Bool

	public init(paused: Bool) {
		self.paused = paused
	}
}

/// One of an agent's `/slug` markdown skills (`GET .../skills`).
public struct AgentSkill: Identifiable, Codable, Hashable, Sendable {
	public enum Status: String, Codable, Sendable {
		case active, archived
	}

	public enum Author: String, Codable, Sendable {
		case agent, user
	}

	public let id: String
	public let agentId: String
	public let slug: String
	/// Always the canonical slash form, e.g. `/weekly-status`.
	public let command: String
	public let title: String
	public let description: String
	public let body: String
	public let status: Status
	public let authoredBy: Author
	public let lastUsedAt: String?
	public let archivedAt: String?
	public let createdAt: String
	public let updatedAt: String

	public init(
		id: String, agentId: String, slug: String, command: String? = nil, title: String, description: String,
		body: String, status: Status = .active, authoredBy: Author = .user, lastUsedAt: String? = nil,
		archivedAt: String? = nil, createdAt: String = "2026-12-28T00:00:00.000Z",
		updatedAt: String = "2026-12-28T00:00:00.000Z"
	) {
		self.id = id
		self.agentId = agentId
		self.slug = slug
		self.command = command ?? "/\(slug)"
		self.title = title
		self.description = description
		self.body = body
		self.status = status
		self.authoredBy = authoredBy
		self.lastUsedAt = lastUsedAt
		self.archivedAt = archivedAt
		self.createdAt = createdAt
		self.updatedAt = updatedAt
	}
}

/// Body for create-or-update of an agent skill (`PUT .../skills/{slug}`).
public struct AgentSkillInput: Encodable, Hashable, Sendable {
	public let title: String
	public let description: String
	public let body: String

	public init(title: String, description: String, body: String) {
		self.title = title
		self.description = description
		self.body = body
	}
}

/// `GET /api/v1/orgs/{orgId}/agents/{agentId}/skills`.
public struct AgentSkillsResponse: Codable, Hashable, Sendable {
	public let skills: [AgentSkill]

	public init(skills: [AgentSkill]) {
		self.skills = skills
	}
}

/// `PUT /api/v1/orgs/{orgId}/agents/{agentId}/skills/{slug}`.
public struct SaveAgentSkillResponse: Codable, Hashable, Sendable {
	public let skill: AgentSkill
	public let created: Bool
	public let reactivated: Bool

	public init(skill: AgentSkill, created: Bool, reactivated: Bool) {
		self.skill = skill
		self.created = created
		self.reactivated = reactivated
	}
}

/// `DELETE /api/v1/orgs/{orgId}/agents/{agentId}/skills/{slug}`.
public struct DeleteAgentSkillResponse: Codable, Hashable, Sendable {
	public let archived: Bool
	public let slug: String

	public init(archived: Bool, slug: String) {
		self.archived = archived
		self.slug = slug
	}
}

/// `POST /api/v1/orgs/{orgId}/agents/{agentId}/connect-token`: a five-minute token for the agent
/// WebSocket, `/agents/{agent}/{name}?hare_token={token}`. Fetch a fresh one on every reconnect.
public struct ConnectToken: Codable, Hashable, Sendable {
	public let token: String
	public let agent: String
	public let name: String
}

/// Every non-2xx `/api/v1` body.
public struct APIErrorBody: Codable, Hashable, Sendable {
	public let error: String
	public let message: String
}

/// The three model catalogs: chat models, text to speech and speech to text.
public enum CatalogKind: String, Codable, Sendable, CaseIterable {
	case chat, tts, stt
}

/// `GET /api/v1/catalog/{kind}`: the models hare offers, priced from the live Workers AI catalog.
public struct CatalogResponse: Codable, Hashable, Sendable {
	public let kind: CatalogKind
	public let models: [CatalogModel]

	public init(kind: CatalogKind, models: [CatalogModel]) {
		self.kind = kind
		self.models = models
	}
}

/// One offered model. Prices are integer micro-USD per unit: `input`/`output` per million tokens for chat
/// models, and the catalog's own unit names (e.g. "per 1k characters") for speech models.
public struct CatalogModel: Codable, Hashable, Sendable, Identifiable {
	public let id: String
	public let label: String
	public let price: [String: Int]
	public let contextWindow: Int?
	/// The reasoning efforts the model takes, lowest first; empty when it takes none hare can set.
	public let efforts: [String]
	/// Text-to-speech speakers.
	public let voices: [String]
	public let deprecationDate: String?

	public init(
		id: String, label: String, price: [String: Int] = [:], contextWindow: Int? = nil, efforts: [String] = [],
		voices: [String] = [], deprecationDate: String? = nil
	) {
		self.id = id
		self.label = label
		self.price = price
		self.contextWindow = contextWindow
		self.efforts = efforts
		self.voices = voices
		self.deprecationDate = deprecationDate
	}
}

/// Non-secret header metadata advertised by an MCP catalog entry.
public struct McpCatalogHeaderHint: Codable, Hashable, Sendable {
	public let name: String
	public let description: String?
	public let isSecret: Bool
	public let isRequired: Bool

	public init(name: String, description: String? = nil, isSecret: Bool = false, isRequired: Bool = false) {
		self.name = name
		self.description = description
		self.isSecret = isSecret
		self.isRequired = isRequired
	}
}

/// One free, direct remote MCP server returned by `GET /api/v1/mcp/catalog`.
public struct McpCatalogEntry: Codable, Hashable, Sendable, Identifiable {
	public let id: String
	public let name: String
	public let title: String
	public let description: String
	public let url: String
	public let transport: String
	public let headers: [McpCatalogHeaderHint]
	public let websiteUrl: String?
	public let repositoryUrl: String?
	public let source: String
	public let requiresAuth: Bool?
	public let category: String?

	public init(
		id: String, name: String, title: String, description: String, url: String, transport: String,
		headers: [McpCatalogHeaderHint] = [], websiteUrl: String? = nil, repositoryUrl: String? = nil,
		source: String = "registry", requiresAuth: Bool? = nil, category: String? = nil
	) {
		self.id = id
		self.name = name
		self.title = title
		self.description = description
		self.url = url
		self.transport = transport
		self.headers = headers
		self.websiteUrl = websiteUrl
		self.repositoryUrl = repositoryUrl
		self.source = source
		self.requiresAuth = requiresAuth
		self.category = category
	}
}

/// `GET /api/v1/mcp/catalog`: curated and Official MCP Registry remote servers.
public struct McpCatalogResponse: Codable, Hashable, Sendable {
	public let entries: [McpCatalogEntry]
	public let degraded: Bool

	public init(entries: [McpCatalogEntry], degraded: Bool = false) {
		self.entries = entries
		self.degraded = degraded
	}
}

/// `GET /api/v1/orgs/{orgId}/agents/{agentId}/definition`: the active definition (every default filled in),
/// whether the caller may edit it, and the reasoning effort each model is actually sent.
public struct AgentDefinitionResponse: Codable, Hashable, Sendable {
	public struct AgentRef: Codable, Hashable, Sendable {
		public let id: String
		public let name: String
		/// nil before the first version.
		public let versionNumber: Int?
	}

	public struct Sent: Codable, Hashable, Sendable {
		public let model: String
		public let fallback: String
	}

	public let agent: AgentRef
	public let canEdit: Bool
	/// An `AgentDefinitionV1`, kept as JSON: the settings form reads and writes it by schema path.
	public let definition: JSONValue
	public let sent: Sent

	public init(agent: AgentRef, canEdit: Bool, definition: JSONValue, sent: Sent) {
		self.agent = agent
		self.canEdit = canEdit
		self.definition = definition
		self.sent = sent
	}
}

extension AgentDefinitionResponse.AgentRef {
	public init(id: String, name: String, version: Int?) {
		self.id = id
		self.name = name
		versionNumber = version
	}

	/// `versionNumber` is required and nullable: encode nil as null, not as a missing key.
	public func encode(to encoder: any Encoder) throws {
		var container = encoder.container(keyedBy: CodingKeys.self)
		try container.encode(id, forKey: .id)
		try container.encode(name, forKey: .name)
		try container.encode(versionNumber, forKey: .versionNumber)
	}
}

/// `POST /api/v1/orgs/{orgId}/agents/{agentId}/versions` with `{ "definition": … }`.
public struct SaveVersionResponse: Codable, Hashable, Sendable {
	public let versionId: String
	public let versionNumber: Int

	public init(versionId: String, versionNumber: Int) {
		self.versionId = versionId
		self.versionNumber = versionNumber
	}
}

/// One of an agent's MCP servers as this member's instance sees it (`McpServerStatus` in @hare/definition).
public struct McpServerStatus: Codable, Hashable, Sendable, Identifiable {
	public enum State: String, Codable, Sendable {
		case authenticating, connecting, connected, discovering, ready, failed, rejected
	}

	public var id: String { name }
	public let name: String
	public let url: String
	public let state: State
	/// Where this member signs in, while the server is authenticating; only https URLs are kept.
	public let authUrl: String?
	/// May hold provider text: render as plain text only.
	public let error: String?
	public let transport: String?
	public let authState: String?
	public let lastCheckedAt: String?
	public let lastConnectedAt: String?
	public let toolCount: Int?
	public let tools: [String]?
	public let recentToolsUsed: [String]?
	public let disabled: Bool?

	public init(
		name: String, url: String, state: State, authUrl: String? = nil, error: String? = nil,
		transport: String? = nil, authState: String? = nil, lastCheckedAt: String? = nil,
		lastConnectedAt: String? = nil, toolCount: Int? = nil, tools: [String]? = nil,
		recentToolsUsed: [String]? = nil, disabled: Bool? = nil
	) {
		self.name = name
		self.url = url
		self.state = state
		self.authUrl = authUrl
		self.error = error
		self.transport = transport
		self.authState = authState
		self.lastCheckedAt = lastCheckedAt
		self.lastConnectedAt = lastConnectedAt
		self.toolCount = toolCount
		self.tools = tools
		self.recentToolsUsed = recentToolsUsed
		self.disabled = disabled
	}

	/// Whether the member has to act before the agent can use this server: sign in, retry, or fix a URL.
	public var needsAction: Bool {
		switch state {
		case .authenticating, .failed, .rejected: true
		case .connecting, .connected, .discovering, .ready: false
		}
	}

	/// The sign-in page to open, only ever an https URL.
	public var signInURL: URL? {
		guard let authUrl, let url = URL(string: authUrl), url.scheme?.lowercased() == "https",
			let host = url.host(), !host.isEmpty
		else { return nil }
		return url
	}

	/// The connection in the member's words, or why the server is not usable yet.
	public var stateText: String {
		let detail = error.flatMap { $0.isEmpty ? nil : $0 }
		return switch state {
		case .authenticating: "Needs sign-in. Its tools stay hidden until you connect."
		case .failed: detail.map { "Failed: \($0)" } ?? "Failed to connect."
		case .rejected: detail.map { "Refused: \($0)" } ?? "Hare refuses this server URL."
		case .connecting, .discovering: detail ?? "Connecting…"
		case .connected, .ready: detail ?? "Connected"
		}
	}
}

/// One sub-agent's MCP servers as that sub-agent's own instance sees them (`SubAgentMcpStatus` in
/// @hare/definition). Its sign-in happens on the sub-agent's instance, not this one's.
public struct SubAgentMcpStatus: Codable, Hashable, Sendable, Identifiable {
	public var id: String { agentId }
	public let agentId: String
	public let agentName: String
	public let servers: [McpServerStatus]

	public init(agentId: String, agentName: String, servers: [McpServerStatus]) {
		self.agentId = agentId
		self.agentName = agentName
		self.servers = servers
	}

	/// The sub-agent's servers this member has to sign in to, retry or fix before it can use them.
	public var serversNeedingAction: [McpServerStatus] { servers.filter(\.needsAction) }
}

/// `POST /api/v1/reports`: a message report queued for moderation review.
public struct ReportMessageResponse: Codable, Hashable, Sendable {
	public let id: String
	public let status: String
	public let messageId: String
	public let conversationId: String
	public let createdAt: String

	public init(id: String, status: String, messageId: String, conversationId: String, createdAt: String) {
		self.id = id
		self.status = status
		self.messageId = messageId
		self.conversationId = conversationId
		self.createdAt = createdAt
	}
}
