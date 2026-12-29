import Foundation

// MARK: - Account OAuth Connected Apps

/// An external OAuth client consent granted by the signed-in user (`GET /api/v1/me/connected-apps`).
public struct ConnectedOAuthApp: Identifiable, Hashable, Codable, Sendable {
	public var id: String { consentId }
	public let consentId: String
	public let clientId: String
	public let clientName: String?
	public let clientUri: String?
	public let clientIcon: String?
	public let clientDisabled: Bool
	public let scopes: [String]
	public let organizationId: String?
	public let organizationName: String?
	public let createdAt: String
	public let updatedAt: String

	public init(
		consentId: String,
		clientId: String,
		clientName: String? = nil,
		clientUri: String? = nil,
		clientIcon: String? = nil,
		clientDisabled: Bool = false,
		scopes: [String] = [],
		organizationId: String? = nil,
		organizationName: String? = nil,
		createdAt: String,
		updatedAt: String
	) {
		self.consentId = consentId
		self.clientId = clientId
		self.clientName = clientName
		self.clientUri = clientUri
		self.clientIcon = clientIcon
		self.clientDisabled = clientDisabled
		self.scopes = scopes
		self.organizationId = organizationId
		self.organizationName = organizationName
		self.createdAt = createdAt
		self.updatedAt = updatedAt
	}

	/// User-facing name, falling back to `clientId` when `clientName` is absent or blank.
	public var displayName: String {
		let trimmed = clientName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
		return trimmed.isEmpty ? clientId : trimmed
	}

	/// Human-readable label matching `@hare/core/schemas`'s `MCP_SCOPE_CATALOG`.
	public static func scopeLabel(_ scope: String) -> String {
		switch scope {
		case "hare:read": "Read your workspace"
		case "hare:write": "Make changes"
		case "hare:admin": "Platform administration"
		default: scope
		}
	}
}

/// `GET /api/v1/me/connected-apps`.
public struct ConnectedOAuthAppsResponse: Codable, Hashable, Sendable {
	public let apps: [ConnectedOAuthApp]

	public init(apps: [ConnectedOAuthApp]) {
		self.apps = apps
	}
}

/// `DELETE /api/v1/me/connected-apps/:consentId`.
public struct RevokedConnectedOAuthAppResponse: Codable, Hashable, Sendable {
	public let revoked: Bool
	public let consentId: String

	public init(revoked: Bool, consentId: String) {
		self.revoked = revoked
		self.consentId = consentId
	}
}

// MARK: - Linked Sign-In Methods

/// A sign-in provider account linked to the signed-in user (`GET /api/v1/me/linked-accounts`).
public struct LinkedAccount: Identifiable, Hashable, Codable, Sendable {
	public let id: String
	public let providerId: String
	public let accountId: String
	public let createdAt: String
	public let updatedAt: String

	public init(
		id: String,
		providerId: String,
		accountId: String,
		createdAt: String,
		updatedAt: String
	) {
		self.id = id
		self.providerId = providerId
		self.accountId = accountId
		self.createdAt = createdAt
		self.updatedAt = updatedAt
	}

	public var providerDisplayName: String {
		switch providerId {
		case "github": "GitHub"
		case "apple": "Apple"
		case "credential": "Email and password"
		default: providerId.prefix(1).uppercased() + providerId.dropFirst()
		}
	}

	public var providerSystemImage: String {
		switch providerId {
		case "github": "chevron.left.forwardslash.chevron.right"
		case "apple": "apple.logo"
		case "credential": "envelope"
		default: "link"
		}
	}
}

/// `GET /api/v1/me/linked-accounts`.
public struct LinkedAccountsResponse: Codable, Hashable, Sendable {
	public let accounts: [LinkedAccount]

	public init(accounts: [LinkedAccount]) {
		self.accounts = accounts
	}
}

/// `DELETE /api/v1/me/linked-accounts/:accountId`.
public struct UnlinkedAccountResponse: Codable, Hashable, Sendable {
	public let unlinked: Bool
	public let accountId: String

	public init(unlinked: Bool, accountId: String) {
		self.unlinked = unlinked
		self.accountId = accountId
	}
}

// MARK: - Invite Acceptance & Deep Links

/// `POST /api/v1/invites/:invitationId/accept`.
public struct AcceptedInviteResponse: Codable, Hashable, Sendable {
	public let organizationId: String
	public let role: OrgRole

	public init(organizationId: String, role: OrgRole) {
		self.organizationId = organizationId
		self.role = role
	}
}

/// Extracts a validated Hare invitation identifier from deep-link URLs or manual user input.
public enum InviteDeepLink {
	/// Extracts an invitation ID from `hare://invite/<id>`, `hare:///invite/<id>`, or `https://<host>/invite/<id>`.
	public static func invitationID(from url: URL) -> String? {
		guard let scheme = url.scheme?.lowercased() else { return nil }
		let segments = url.pathComponents.filter { $0 != "/" }
		switch scheme {
		case "hare":
			let host = url.host?.lowercased() ?? ""
			if host == "invite" {
				guard segments.count == 1 else { return nil }
				return validatedID(segments[0])
			}
			if host.isEmpty, segments.count == 2, segments[0].lowercased() == "invite" {
				return validatedID(segments[1])
			}
			return nil
		case "https", "http":
			guard url.host?.isEmpty == false, segments.count == 2, segments[0].lowercased() == "invite" else {
				return nil
			}
			return validatedID(segments[1])
		default:
			return nil
		}
	}

	/// Accepts either a pasted invite URL (`https://.../invite/<id>`, `hare://invite/<id>`) or a raw invitation ID.
	public static func invitationID(fromInput input: String) -> String? {
		let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
		guard !trimmed.isEmpty else { return nil }
		if trimmed.contains("://"), let url = URL(string: trimmed) {
			return invitationID(from: url)
		}
		return validatedID(trimmed)
	}

	private static func validatedID(_ raw: String) -> String? {
		let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
		guard !trimmed.isEmpty, trimmed != ".", trimmed != ".." else { return nil }
		guard trimmed.rangeOfCharacter(from: .whitespacesAndNewlines) == nil else { return nil }
		guard !trimmed.contains("/"), !trimmed.contains("?"), !trimmed.contains("#") else { return nil }
		return trimmed
	}
}
