import CryptoKit
import Foundation

/// A verified Apple credential from `ASAuthorizationAppleIDCredential`, ready for hare-web's
/// `POST /api/auth/sign-in/social` id-token flow.
public struct AppleSignInCredential: Equatable, Sendable {
	public let identityToken: String
	/// Single use; hare-web trades it for the token that ends Hare's access when the account is deleted.
	public let authorizationCode: String?
	public let nonce: String?
	public let email: String?
	public let firstName: String?
	public let lastName: String?

	public init(
		identityToken: String,
		authorizationCode: String? = nil,
		nonce: String? = nil,
		email: String? = nil,
		firstName: String? = nil,
		lastName: String? = nil
	) {
		self.identityToken = identityToken
		self.authorizationCode = authorizationCode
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

	/// Maps `ASAuthorizationError` codes to cancellation or user-actionable `SignInError`s.
	public static func mappedError(_ error: any Error) -> any Error {
		let ns = error as NSError
		guard ns.domain == "com.apple.AuthenticationServices.AuthorizationError" else { return error }
		switch ns.code {
		case 1001:
			return CancellationError()
		case 1000:
			return SignInError.tokenRequestFailed(
				"Sign in with Apple could not be completed. Make sure you are signed in to an Apple Account in Settings and try again.")
		case 1005:
			return SignInError.tokenRequestFailed("Sign in with Apple requires user interaction.")
		case 1002, 1003, 1004:
			return SignInError.tokenRequestFailed(error.localizedDescription)
		default:
			return error
		}
	}
}
