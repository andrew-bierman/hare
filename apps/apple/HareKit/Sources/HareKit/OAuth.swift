import CryptoKit
import Foundation
import Synchronization

/// The native OAuth client hare-web registers (`NATIVE_CLIENT` in apps/web/src/lib/auth.ts): public,
/// authorization code with PKCE (S256), no client secret.
public enum OAuthClient {
	public static let clientId = "hare-apple"
	public static let callbackScheme = "hare"
	public static let redirectURI = "hare://oauth/callback"
	public static let scopes = ["openid", "profile", "email", "offline_access"]
}

/// A PKCE verifier and its S256 challenge (RFC 7636).
public struct PKCE: Sendable {
	public let verifier: String
	public let challenge: String

	public init(verifier: String = PKCE.randomURLSafe(byteCount: 32)) {
		self.verifier = verifier
		challenge = Data(SHA256.hash(data: Data(verifier.utf8))).base64URLEncoded()
	}

	public static func randomURLSafe(byteCount: Int) -> String {
		var generator = SystemRandomNumberGenerator()
		return Data((0..<byteCount).map { _ in UInt8.random(in: .min ... .max, using: &generator) })
			.base64URLEncoded()
	}
}

extension Data {
	func base64URLEncoded() -> String {
		let encoded = base64EncodedData()
		var out: [UInt8] = []
		out.reserveCapacity(encoded.count)
		for byte in encoded {
			switch byte {
			case 0x2B: out.append(0x2D) // '+' -> '-'
			case 0x2F: out.append(0x5F) // '/' -> '_'
			case 0x3D: continue // strip '=' padding
			default: out.append(byte)
			}
		}
		return String(decoding: out, as: UTF8.self)
	}
}

/// Tokens from `/api/auth/oauth2/token`, kept in the Keychain.
public struct TokenSet: Codable, Equatable, Sendable {
	public let accessToken: String
	public let refreshToken: String?
	public let expiresAt: Date

	public init(accessToken: String, refreshToken: String?, expiresAt: Date) {
		self.accessToken = accessToken
		self.refreshToken = refreshToken
		self.expiresAt = expiresAt
	}

	/// Expired, or within a minute of it.
	public func isStale(now: Date = .now) -> Bool { expiresAt.timeIntervalSince(now) < 60 }
}

public enum SignInError: LocalizedError, Equatable {
	case stateMismatch
	case denied(String)
	case missingCode
	case tokenRequestFailed(String)
	case notSignedIn

	public var errorDescription: String? {
		switch self {
		case .stateMismatch: "The sign-in response did not match this request."
		case .denied(let reason): "Sign-in was refused (\(reason))."
		case .missingCode: "The sign-in response had no authorization code."
		case .tokenRequestFailed(let reason): "Sign-in could not finish (\(reason))."
		case .notSignedIn: "Sign in first."
		}
	}
}

/// URLs and requests of the authorization code + PKCE flow against hare-web.
public struct OAuthFlow: Sendable {
	public let baseURL: URL

	public init(baseURL: URL) {
		self.baseURL = baseURL
	}

	/// `resource` of every token request: the API's audience, so the access token is a JWT for `/api/v1`.
	public var resource: String { baseURL.appending(path: "api/v1").absoluteString }

	public func authorizeURL(pkce: PKCE, state: String) -> URL {
		var components = URLComponents(
			url: baseURL.appending(path: "api/auth/oauth2/authorize"), resolvingAgainstBaseURL: false)!
		components.queryItems = [
			.init(name: "client_id", value: OAuthClient.clientId),
			.init(name: "response_type", value: "code"),
			.init(name: "redirect_uri", value: OAuthClient.redirectURI),
			.init(name: "scope", value: OAuthClient.scopes.joined(separator: " ")),
			.init(name: "state", value: state),
			.init(name: "code_challenge", value: pkce.challenge),
			.init(name: "code_challenge_method", value: "S256"),
		]
		return components.url!
	}

	/// The code from the callback, after checking `state`.
	public func code(from callback: URL, expectedState: String) throws -> String {
		let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
		var error: String?
		var state: String?
		var code: String?
		for item in items {
			switch item.name {
			case "error" where error == nil: error = item.value
			case "state" where state == nil: state = item.value
			case "code" where code == nil: code = item.value
			default: break
			}
		}
		if let error { throw SignInError.denied(error) }
		guard state == expectedState else { throw SignInError.stateMismatch }
		guard let code, !code.isEmpty else { throw SignInError.missingCode }
		return code
	}

	public func codeExchangeRequest(code: String, pkce: PKCE) -> URLRequest {
		tokenRequest([
			"grant_type": "authorization_code",
			"code": code,
			"redirect_uri": OAuthClient.redirectURI,
			"code_verifier": pkce.verifier,
		])
	}

	public func refreshRequest(refreshToken: String) -> URLRequest {
		tokenRequest(["grant_type": "refresh_token", "refresh_token": refreshToken])
	}

	/// Verifies a native Apple identity token with hare-web and starts a browser session for the
	/// `hare-apple` OAuth client. The nonce is the raw value; the Apple request hashed it.
	public func appleSignInRequest(_ credential: AppleSignInCredential) throws -> URLRequest {
		struct AppleUserName: Encodable, Sendable {
			let firstName: String?
			let lastName: String?
		}
		struct AppleUser: Encodable, Sendable {
			let name: AppleUserName?
			let email: String?
		}
		struct IdToken: Encodable, Sendable {
			let token: String
			let nonce: String?
			let user: AppleUser?
		}
		struct Body: Encodable, Sendable {
			let provider: String
			let idToken: IdToken
		}

		func nonEmpty(_ value: String?) -> String? {
			guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
				return nil
			}
			return trimmed
		}

		let firstName = nonEmpty(credential.firstName)
		let lastName = nonEmpty(credential.lastName)
		let email = nonEmpty(credential.email)
		let user = (firstName != nil || lastName != nil || email != nil)
			? AppleUser(
				name: (firstName != nil || lastName != nil)
					? AppleUserName(firstName: firstName, lastName: lastName) : nil,
				email: email)
			: nil
		let body = Body(
			provider: "apple",
			idToken: IdToken(token: credential.identityToken, nonce: nonEmpty(credential.nonce), user: user))

		var request = URLRequest(url: baseURL.appending(path: "api/auth/sign-in/social"))
		request.httpMethod = "POST"
		request.httpShouldHandleCookies = false
		request.setValue("application/json", forHTTPHeaderField: "Content-Type")
		request.setValue("application/json", forHTTPHeaderField: "Accept")
		request.httpBody = try Self.sharedEncoder.withLock { try $0.encode(body) }
		return request
	}

	private static let sharedEncoder = Mutex(JSONEncoder())
	private static let sharedDecoder = Mutex(JSONDecoder())
	private static let cookieAttributes: Set<String> = [
		"expires", "path", "domain", "samesite", "max-age", "secure", "httponly",
	]
	private static let rfc3986Unreserved = CharacterSet(
		charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")

	/// The `Cookie` header for a follow-up request, built from `Set-Cookie` response headers.
	static func cookieHeader(from response: HTTPURLResponse) -> String? {
		if let url = response.url {
			var headerFields: [String: String] = [:]
			for (key, value) in response.allHeaderFields {
				if let name = key as? String, let string = value as? String {
					headerFields[name] = string
				}
			}
			let cookies = HTTPCookie.cookies(withResponseHeaderFields: headerFields, for: url)
			if !cookies.isEmpty {
				return cookies.map { "\($0.name)=\($0.value)" }.joined(separator: "; ")
			}
		}

		var rawValues: [String] = []
		for (key, value) in response.allHeaderFields {
			guard let name = key as? String, name.caseInsensitiveCompare("Set-Cookie") == .orderedSame else { continue }
			if let string = value as? String { rawValues.append(string) }
		}
		if rawValues.isEmpty, let combined = response.value(forHTTPHeaderField: "Set-Cookie") {
			rawValues.append(combined)
		}

		var pairs: [String] = []
		var seenNames: Set<String> = []
		for raw in rawValues {
			for line in raw.components(separatedBy: "\n") {
				for part in line.components(separatedBy: ",") {
					let pair = part.split(separator: ";", maxSplits: 1, omittingEmptySubsequences: true)
						.first.map { String($0) }?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
					guard let equals = pair.firstIndex(of: "=") else { continue }
					let name = String(pair[..<equals]).trimmingCharacters(in: .whitespaces)
					let value = String(pair[pair.index(after: equals)...]).trimmingCharacters(in: .whitespaces)
					guard !name.isEmpty, !value.isEmpty, !Self.cookieAttributes.contains(name.lowercased()) else { continue }
					guard seenNames.insert(name).inserted else { continue }
					pairs.append("\(name)=\(value)")
				}
			}
		}
		return pairs.isEmpty ? nil : pairs.joined(separator: "; ")
	}

	private func tokenRequest(_ fields: [String: String]) -> URLRequest {
		var request = URLRequest(url: baseURL.appending(path: "api/auth/oauth2/token"))
		request.httpMethod = "POST"
		request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
		var all = fields
		all["client_id"] = OAuthClient.clientId
		all["resource"] = resource
		request.httpBody = Data(OAuthFlow.formEncode(all).utf8)
		return request
	}

	/// `application/x-www-form-urlencoded`, escaping everything outside RFC 3986's unreserved set.
	static func formEncode(_ fields: [String: String]) -> String {
		let escape = { (value: String) in value.addingPercentEncoding(withAllowedCharacters: Self.rfc3986Unreserved) ?? "" }
		return fields.sorted { $0.key < $1.key }.map { "\(escape($0.key))=\(escape($0.value))" }
			.joined(separator: "&")
	}

	/// Parses a token response body.
	public static func tokens(from data: Data, now: Date = .now) throws -> TokenSet {
		struct Body: Decodable, Sendable {
			let access_token: String
			let refresh_token: String?
			let expires_in: Double?
		}
		let body = try Self.sharedDecoder.withLock { try $0.decode(Body.self, from: data) }
		return TokenSet(
			accessToken: body.access_token,
			refreshToken: body.refresh_token,
			expiresAt: now.addingTimeInterval(body.expires_in ?? 3600)
		)
	}
}
