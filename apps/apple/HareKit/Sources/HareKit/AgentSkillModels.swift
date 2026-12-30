import Foundation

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
