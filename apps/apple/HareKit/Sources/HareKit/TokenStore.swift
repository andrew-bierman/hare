import Foundation
import Security
import Synchronization

/// Where the signed-in user's tokens live.
public protocol TokenStore: Sendable {
	func load() throws -> TokenSet?
	func save(_ tokens: TokenSet) throws
	func clear() throws
}

/// Tokens in the Keychain as one generic-password item, readable only on this device after first unlock.
public struct KeychainTokenStore: TokenStore {
	private static let sharedDecoder = Mutex(JSONDecoder())
	private static let sharedEncoder = Mutex(JSONEncoder())

	public let service: String
	public let account: String

	public init(service: String = "com.biermancollective.hare", account: String = "oauth-tokens") {
		self.service = service
		self.account = account
	}

	private var query: [String: Any] {
		[
			kSecClass as String: kSecClassGenericPassword,
			kSecAttrService as String: service,
			kSecAttrAccount as String: account,
		]
	}

	public func load() throws -> TokenSet? {
		var query = query
		query[kSecReturnData as String] = true
		query[kSecMatchLimit as String] = kSecMatchLimitOne
		var result: CFTypeRef?
		let status = SecItemCopyMatching(query as CFDictionary, &result)
		if status == errSecItemNotFound { return nil }
		guard status == errSecSuccess, let data = result as? Data else { throw KeychainError(status: status) }
		return try Self.sharedDecoder.withLock { try $0.decode(TokenSet.self, from: data) }
	}

	public func save(_ tokens: TokenSet) throws {
		let data = try Self.sharedEncoder.withLock { try $0.encode(tokens) }
		let update: [String: Any] = [
			kSecValueData as String: data,
			kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
		]
		var status = SecItemUpdate(query as CFDictionary, update as CFDictionary)
		if status == errSecItemNotFound {
			status = SecItemAdd(query.merging(update) { $1 } as CFDictionary, nil)
		} else if status != errSecSuccess {
			SecItemDelete(query as CFDictionary)
			status = SecItemAdd(query.merging(update) { $1 } as CFDictionary, nil)
		}
		guard status == errSecSuccess else { throw KeychainError(status: status) }
	}

	public func clear() throws {
		let status = SecItemDelete(query as CFDictionary)
		guard status == errSecSuccess || status == errSecItemNotFound else { throw KeychainError(status: status) }
	}
}

public struct KeychainError: LocalizedError {
	public let status: OSStatus
	public var errorDescription: String? {
		"Keychain error \(status): \(SecCopyErrorMessageString(status, nil) as String? ?? "unknown")"
	}
}

/// Tokens in memory, for tests and previews.
public final class InMemoryTokenStore: TokenStore, @unchecked Sendable {
	private let lock = NSLock()
	private var tokens: TokenSet?

	public init(_ tokens: TokenSet? = nil) {
		self.tokens = tokens
	}

	public func load() throws -> TokenSet? { lock.withLock { tokens } }
	public func save(_ tokens: TokenSet) throws { lock.withLock { self.tokens = tokens } }
	public func clear() throws { lock.withLock { tokens = nil } }
}
