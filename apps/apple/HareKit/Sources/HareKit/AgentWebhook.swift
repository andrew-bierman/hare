import Foundation

/// An agent's inbound Standard Webhooks endpoint (`GET/PATCH /api/v1/orgs/{orgId}/agents/{agentId}/webhook`).
/// The signing secret is never returned by this read or update response.
public struct AgentWebhook: Codable, Hashable, Sendable {
	public let configured: Bool
	public let endpointId: String?
	public let url: String?
	public let enabled: Bool
	public let targetUserId: String?
	public let createdAt: String?
	public let updatedAt: String?
	public let lastReceivedAt: String?
	public let lastStatus: WebhookDelivery?
	/// The latest rejection, kept after later accepted deliveries.
	public let lastRejectedAt: String?
	public let lastRejectionReason: WebhookRejection?

	public init(
		configured: Bool = false,
		endpointId: String? = nil,
		url: String? = nil,
		enabled: Bool = false,
		targetUserId: String? = nil,
		createdAt: String? = nil,
		updatedAt: String? = nil,
		lastReceivedAt: String? = nil,
		lastStatus: WebhookDelivery? = nil,
		lastRejectedAt: String? = nil,
		lastRejectionReason: WebhookRejection? = nil
	) {
		self.configured = configured
		self.endpointId = endpointId
		self.url = url
		self.enabled = enabled
		self.targetUserId = targetUserId
		self.createdAt = createdAt
		self.updatedAt = updatedAt
		self.lastReceivedAt = lastReceivedAt
		self.lastStatus = lastStatus
		self.lastRejectedAt = lastRejectedAt
		self.lastRejectionReason = lastRejectionReason
	}

	/// The state `GET .../webhook` returns before an endpoint has been created.
	public static let unconfigured = AgentWebhook()

	/// A copy with just `enabled` replaced, for updating the toggle before the server confirms.
	public func settingEnabled(_ enabled: Bool) -> AgentWebhook {
		AgentWebhook(
			configured: configured,
			endpointId: endpointId,
			url: url,
			enabled: enabled,
			targetUserId: targetUserId,
			createdAt: createdAt,
			updatedAt: updatedAt,
			lastReceivedAt: lastReceivedAt,
			lastStatus: lastStatus,
			lastRejectedAt: lastRejectedAt,
			lastRejectionReason: lastRejectionReason
		)
	}
}

/// `POST /api/v1/orgs/{orgId}/agents/{agentId}/webhook`: creates or rotates an endpoint's signing secret.
/// `secret` is returned exactly once; it is never read back and is not persisted by HareKit.
public struct AgentWebhookCreated: Codable, Hashable, Sendable {
	public let configured: Bool
	public let endpointId: String?
	public let url: String?
	public let enabled: Bool
	public let targetUserId: String?
	public let createdAt: String?
	public let updatedAt: String?
	public let lastReceivedAt: String?
	public let lastStatus: WebhookDelivery?
	/// The latest rejection, kept after later accepted deliveries.
	public let lastRejectedAt: String?
	public let lastRejectionReason: WebhookRejection?
	public let secret: String

	public init(
		configured: Bool = true,
		endpointId: String? = nil,
		url: String? = nil,
		enabled: Bool = true,
		targetUserId: String? = nil,
		createdAt: String? = nil,
		updatedAt: String? = nil,
		lastReceivedAt: String? = nil,
		lastStatus: WebhookDelivery? = nil,
		lastRejectedAt: String? = nil,
		lastRejectionReason: WebhookRejection? = nil,
		secret: String
	) {
		self.configured = configured
		self.endpointId = endpointId
		self.url = url
		self.enabled = enabled
		self.targetUserId = targetUserId
		self.createdAt = createdAt
		self.updatedAt = updatedAt
		self.lastReceivedAt = lastReceivedAt
		self.lastStatus = lastStatus
		self.lastRejectedAt = lastRejectedAt
		self.lastRejectionReason = lastRejectionReason
		self.secret = secret
	}

	public init(endpoint: AgentWebhook, secret: String) {
		configured = endpoint.configured
		endpointId = endpoint.endpointId
		url = endpoint.url
		enabled = endpoint.enabled
		targetUserId = endpoint.targetUserId
		createdAt = endpoint.createdAt
		updatedAt = endpoint.updatedAt
		lastReceivedAt = endpoint.lastReceivedAt
		lastStatus = endpoint.lastStatus
		lastRejectedAt = endpoint.lastRejectedAt
		lastRejectionReason = endpoint.lastRejectionReason
		self.secret = secret
	}

	/// The endpoint state without the one-time signing secret.
	public var endpoint: AgentWebhook {
		AgentWebhook(
			configured: configured,
			endpointId: endpointId,
			url: url,
			enabled: enabled,
			targetUserId: targetUserId,
			createdAt: createdAt,
			updatedAt: updatedAt,
			lastReceivedAt: lastReceivedAt,
			lastStatus: lastStatus,
			lastRejectedAt: lastRejectedAt,
			lastRejectionReason: lastRejectionReason
		)
	}

	/// Alias for `endpoint`, matching the webhook model naming.
	public var webhook: AgentWebhook { endpoint }
}

/// `PATCH /api/v1/orgs/{orgId}/agents/{agentId}/webhook`: enable or disable the endpoint.
public struct AgentWebhookEnabledInput: Codable, Hashable, Sendable {
	public let enabled: Bool

	public init(enabled: Bool) {
		self.enabled = enabled
	}
}

/// `DELETE /api/v1/orgs/{orgId}/agents/{agentId}/webhook`.
public struct DeleteAgentWebhookResponse: Codable, Hashable, Sendable {
	public let deleted: Bool

	public init(deleted: Bool) {
		self.deleted = deleted
	}
}

public typealias AgentWebhookEndpoint = AgentWebhook
public typealias AgentWebhookCreatedResponse = AgentWebhookCreated
public typealias CreateAgentWebhookResponse = AgentWebhookCreated
public typealias SetAgentWebhookEnabledInput = AgentWebhookEnabledInput
public typealias UpdateAgentWebhookInput = AgentWebhookEnabledInput
public typealias DeleteAgentWebhookOutput = DeleteAgentWebhookResponse
