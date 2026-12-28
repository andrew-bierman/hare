import Foundation

/// `GET /api/v1/orgs/{orgId}/agents/{agentId}/settings-spec`: the settings screen as one json-render spec
/// (J1), built by hare-web from the definition JSON Schema, the live catalog and the effective values. The
/// layout ships server-side; the app only maps the hare catalog to native controls (`HareSettingsCatalog`).
public struct SettingsSpecResponse: Decodable, Sendable {
	public struct AgentInfo: Decodable, Sendable {
		public let id: String
		public let name: String
		public let versionNumber: Int?

		public init(id: String, name: String, versionNumber: Int?) {
			self.id = id
			self.name = name
			self.versionNumber = versionNumber
		}
	}

	public let agent: AgentInfo
	public let canEdit: Bool
	public let spec: JSONValue

	public init(agent: AgentInfo, canEdit: Bool, spec: JSONValue) {
		self.agent = agent
		self.canEdit = canEdit
		self.spec = spec
	}
}
