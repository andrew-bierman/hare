import Foundation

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

/// One of an agent's MCP servers as this member's instance sees it (`McpServerStatus` in @hare/definition).
public struct McpServerStatus: Codable, Hashable, Sendable, Identifiable {
	public enum State: String, Codable, Sendable {
		case authenticating, connecting, connected, discovering, ready, failed, rejected, disconnected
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
		case .connecting, .connected, .discovering, .ready, .disconnected: false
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
		case .disconnected: "Disconnected."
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
