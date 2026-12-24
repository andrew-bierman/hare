import CryptoKit
import Foundation

/// A verified Apple credential from `ASAuthorizationAppleIDCredential`, ready for hare-web's
/// `POST /api/auth/sign-in/social` id-token flow.
public struct AppleSignInCredential: Equatable, Sendable {
	public let identityToken: String
	public let nonce: String?
	public let email: String?
	public let firstName: String?
	public let lastName: String?

	public init(
		identityToken: String,
		nonce: String? = nil,
		email: String? = nil,
		firstName: String? = nil,
		lastName: String? = nil
	) {
		self.identityToken = identityToken
		self.nonce = nonce
		self.email = email
		self.firstName = firstName
		self.lastName = lastName
	}
}

/// Nonce helpers for Sign in with Apple: the request gets the SHA-256 hex digest and the server gets
/// the raw nonce, which Better Auth's Apple provider accepts with `exact-or-sha256`.
public enum AppleSignIn {
	public static func makeNonce(byteCount: Int = 32) -> String {
		var generator = SystemRandomNumberGenerator()
		let bytes = (0..<max(0, byteCount)).map { _ in
			UInt8.random(in: .min ... .max, using: &generator)
		}
		return hex(bytes)
	}

	public static func hashedNonce(_ nonce: String) -> String {
		hex(SHA256.hash(data: Data(nonce.utf8)))
	}

	private static func hex<S: Sequence>(_ bytes: S) -> String where S.Element == UInt8 {
		bytes.map { byte in
			let digits = String(byte, radix: 16)
			return digits.count == 1 ? "0" + digits : digits
		}.joined()
	}
}
