import Foundation

/// Status metadata for one agent MCP server's static HTTP header secret. The API never returns
/// the secret value, only whether one is configured and which header name is public metadata.
public struct McpServerSecretStatus: Codable, Hashable, Sendable {
	public let configured: Bool
	public let headerName: String?
	public let updatedAt: String?

	public init(configured: Bool = false, headerName: String? = nil, updatedAt: String? = nil) {
		self.configured = configured
		self.headerName = headerName
		self.updatedAt = updatedAt
	}
}

/// Request body for `PUT /api/v1/orgs/{orgId}/agents/{agentId}/mcp-servers/{serverName}/secret`.
/// The plaintext secret lives only in this request body and is never persisted in client caches.
public struct McpServerSecretInput: Encodable, Hashable, Sendable {
	public let headerName: String
	public let secret: String

	public init(headerName: String, secret: String) {
		self.headerName = headerName
		self.secret = secret
	}
}

extension McpServerSecretInput: CustomStringConvertible, CustomDebugStringConvertible {
	/// Redacts the secret so accidental logging or interpolation cannot reveal it.
	public var description: String {
		"McpServerSecretInput(headerName: \(headerName), secret: [redacted])"
	}

	public var debugDescription: String { description }
}

/// The field problems the PUT endpoint would reject, checked before sending.
public struct McpHeaderSecretProblems: Equatable, Sendable {
	public let headerName: String?
	public let secret: String?

	public var isValid: Bool { headerName == nil && secret == nil }

	public init(headerName: String? = nil, secret: String? = nil) {
		self.headerName = headerName
		self.secret = secret
	}
}

/// Validation and redaction rules shared with `packages/core/src/mcp-secrets.ts` and the web form.
public enum McpHeaderSecretRules {
	public static let headerNameMaxLength = 256

	/// Validates the pair the PUT endpoint accepts: HTTP token header name plus one-line non-empty value.
	public static func problems(headerName: String, secret: String) -> McpHeaderSecretProblems {
		let trimmed = headerName.trimmingCharacters(in: .whitespacesAndNewlines)
		let headerNameProblem: String?
		if trimmed.isEmpty {
			headerNameProblem = "Enter a header name."
		} else if trimmed.count > headerNameMaxLength {
			headerNameProblem = "Header name must be \(headerNameMaxLength) characters or fewer."
		} else if !isValidHeaderName(trimmed) {
			headerNameProblem =
				"Use HTTP header name characters only: letters, digits, and ! # $ % & * + - . ^ _ ` | ~."
		} else {
			headerNameProblem = nil
		}

		let secretProblem: String?
		if secret.isEmpty {
			secretProblem = "Enter the secret value."
		} else if secret.utf8.contains(where: { $0 == 0x0D || $0 == 0x0A }) {
			secretProblem = "The secret must be a single line."
		} else {
			secretProblem = nil
		}
		return McpHeaderSecretProblems(headerName: headerNameProblem, secret: secretProblem)
	}

	private static func isValidHeaderName(_ name: String) -> Bool {
		let utf8 = name.utf8
		guard !utf8.isEmpty else { return false }
		for b in utf8 {
			guard isHeaderTokenByte(b) else { return false }
		}
		return true
	}

	/// RFC 7230 `tchar`: `!#$%&'*+-.^_`|~0-9A-Za-z`.
	private static func isHeaderTokenByte(_ b: UInt8) -> Bool {
		if (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5A) || (b >= 0x61 && b <= 0x7A) {
			return true
		}
		switch b {
		case 0x21, 0x23, 0x24, 0x25, 0x26, 0x27, 0x2A, 0x2B, 0x2D, 0x2E, 0x5E, 0x5F, 0x60, 0x7C, 0x7E:
			return true
		default:
			return false
		}
	}

	/// Replaces any occurrence of a submitted secret in an error message before it can be shown.
	public static func redact(_ message: String, secret: String) -> String {
		guard !secret.isEmpty else { return message }
		return message.replacingOccurrences(of: secret, with: "[redacted]")
	}
}
