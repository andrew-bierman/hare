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

	public init(
		id: String, name: String, templateId: String, status: Status = .active,
		createdAt: String = "2026-12-21T00:00:00.000Z", modelId: String?
	) {
		self.id = id
		self.name = name
		self.templateId = templateId
		self.status = status
		self.createdAt = createdAt
		self.modelId = modelId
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
