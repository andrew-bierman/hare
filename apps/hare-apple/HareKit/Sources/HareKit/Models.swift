import Foundation

/// A Better Auth organization the signed-in user belongs to.
public struct Org: Identifiable, Hashable, Codable, Sendable {
	public let id: String
	public let name: String

	public init(id: String, name: String) {
		self.id = id
		self.name = name
	}
}

/// A hosted agent in an org.
public struct Agent: Identifiable, Hashable, Codable, Sendable {
	public let id: String
	public let orgId: String
	public let name: String
	public let model: String

	public init(id: String, orgId: String, name: String, model: String) {
		self.id = id
		self.orgId = orgId
		self.name = name
		self.model = model
	}
}
