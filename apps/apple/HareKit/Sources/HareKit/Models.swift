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

/// `PUT /api/v1/orgs/{orgId}/agents/{agentId}/archived`: whether the agent is now archived.
public struct SetAgentArchivedResponse: Codable, Hashable, Sendable {
	public let archived: Bool

	public init(archived: Bool) {
		self.archived = archived
	}
}

/// `DELETE /api/v1/orgs/{orgId}/agents/{agentId}`: the deleted agent's id.
public struct DeleteAgentResponse: Codable, Hashable, Sendable {
	public let deleted: Bool
	public let id: String

	public init(deleted: Bool, id: String) {
		self.deleted = deleted
		self.id = id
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
