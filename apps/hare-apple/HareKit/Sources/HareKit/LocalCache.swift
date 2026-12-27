import CryptoKit
import Foundation

/// Identifies a cached payload in `LocalCache`.
public enum CacheKey: Hashable, Sendable {
	case user
	case orgs
	case selectedOrgID
	case agents(orgID: Org.ID)
	case activity(orgID: Org.ID)
	case chatSession(orgID: Org.ID, agentID: Agent.ID)

	var fileName: String {
		switch self {
		case .user: "user.json"
		case .orgs: "orgs.json"
		case .selectedOrgID: "selected-org.json"
		case .agents(let orgID): "agents-\(Self.digest(orgID)).json"
		case .activity(let orgID): "activity-\(Self.digest(orgID)).json"
		case .chatSession(let orgID, let agentID): "chat-\(Self.digest("\(orgID)/\(agentID)")).json"
		}
	}

	private static func digest(_ input: String) -> String {
		let hash = SHA256.hash(data: Data(input.utf8))
		return hash.map { String(format: "%02x", $0) }.joined()
	}
}

/// Persisted snapshot of a `ChatSession`'s recent messages and settings for instant hydration.
public struct CachedChatSession: Codable, Hashable, Sendable {
	public let messages: [UIMessage]
	public let times: [String: Date]
	public let voiceEnabled: Bool
	public let modelLabel: String?
	public let contextWindow: Int?
	public let compactAfterTokens: Int?
	public let mcpServers: [McpServerStatus]

	public init(
		messages: [UIMessage],
		times: [String: Date],
		voiceEnabled: Bool,
		modelLabel: String?,
		contextWindow: Int?,
		compactAfterTokens: Int?,
		mcpServers: [McpServerStatus]
	) {
		self.messages = messages
		self.times = times
		self.voiceEnabled = voiceEnabled
		self.modelLabel = modelLabel
		self.contextWindow = contextWindow
		self.compactAfterTokens = compactAfterTokens
		self.mcpServers = mcpServers
	}
}

/// Synchronous-read, background-write local cache for stale-while-revalidate hydration.
public protocol LocalCache: Sendable {
	func load<T: Decodable & Sendable>(_ type: T.Type, for key: CacheKey) -> T?
	func save<T: Encodable & Sendable>(_ value: T, for key: CacheKey)
	func remove(for key: CacheKey)
	func clearAll()
}

/// Versioned disk envelope so schema bumps or corrupt files cleanly fall back to a cache miss.
struct CacheEnvelope<Value: Sendable>: Sendable {
	let schemaVersion: Int
	let savedAt: Date
	let value: Value
}

extension CacheEnvelope: Encodable where Value: Encodable {}
extension CacheEnvelope: Decodable where Value: Decodable {}

/// JSON-backed local cache stored under `Caches`, scoped per server `baseURL` and schema version.
/// Reads hit an in-memory mirror first (or decode synchronously from disk on cold launch) so `@MainActor`
/// models hydrate without a blank loading frame; writes and wipes serialize on a background utility queue.
public final class DiskLocalCache: LocalCache, @unchecked Sendable {
	public static let schemaVersion = 1

	public let directory: URL
	private let lock = NSLock()
	private var memory: [CacheKey: any Sendable] = [:]
	private let writeQueue = DispatchQueue(label: "com.biermancollective.hare.local-cache", qos: .utility)

	public convenience init(baseURL: URL) {
		let cachesRoot = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
			?? FileManager.default.temporaryDirectory
		let originHash = SHA256.hash(data: Data(baseURL.absoluteString.utf8))
			.map { String(format: "%02x", $0) }
			.joined()
		let dir = cachesRoot
			.appending(path: "com.biermancollective.hare", directoryHint: .isDirectory)
			.appending(path: "cache", directoryHint: .isDirectory)
			.appending(path: originHash, directoryHint: .isDirectory)
			.appending(path: "v\(Self.schemaVersion)", directoryHint: .isDirectory)
		self.init(directory: dir)
	}

	public init(directory: URL) {
		self.directory = directory
	}

	public func load<T: Decodable & Sendable>(_ type: T.Type, for key: CacheKey) -> T? {
		if let cached = lock.withLock({ memory[key] as? T }) {
			return cached
		}
		let url = fileURL(for: key)
		guard let data = try? Data(contentsOf: url) else { return nil }
		let decoder = JSONDecoder()
		decoder.dateDecodingStrategy = .iso8601
		guard let envelope = try? decoder.decode(CacheEnvelope<T>.self, from: data),
			envelope.schemaVersion == Self.schemaVersion
		else {
			// Corrupt or incompatible schema: drop the file silently and treat as a cache miss.
			writeQueue.async {
				try? FileManager.default.removeItem(at: url)
			}
			return nil
		}
		lock.withLock { memory[key] = envelope.value }
		return envelope.value
	}

	public func save<T: Encodable & Sendable>(_ value: T, for key: CacheKey) {
		lock.withLock { memory[key] = value }
		let url = fileURL(for: key)
		let dir = directory
		writeQueue.async {
			let encoder = JSONEncoder()
			encoder.dateEncodingStrategy = .iso8601
			let envelope = CacheEnvelope(schemaVersion: Self.schemaVersion, savedAt: Date(), value: value)
			guard let data = try? encoder.encode(envelope) else { return }
			try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
			try? data.write(to: url, options: .atomic)
		}
	}

	public func remove(for key: CacheKey) {
		_ = lock.withLock { memory.removeValue(forKey: key) }
		let url = fileURL(for: key)
		writeQueue.async {
			try? FileManager.default.removeItem(at: url)
		}
	}

	public func clearAll() {
		lock.withLock { memory.removeAll() }
		let dir = directory
		writeQueue.async {
			try? FileManager.default.removeItem(at: dir)
		}
	}

	/// Waits for any pending background writes or deletes to finish (for tests).
	public func flush() {
		writeQueue.sync {}
	}

	private func fileURL(for key: CacheKey) -> URL {
		directory.appending(path: key.fileName, directoryHint: .notDirectory)
	}
}

/// In-memory cache for isolated unit tests.
public final class InMemoryLocalCache: LocalCache, @unchecked Sendable {
	private let lock = NSLock()
	private var storage: [CacheKey: any Sendable] = [:]

	public init() {}

	public func load<T: Decodable & Sendable>(_ type: T.Type, for key: CacheKey) -> T? {
		lock.withLock { storage[key] as? T }
	}

	public func save<T: Encodable & Sendable>(_ value: T, for key: CacheKey) {
		lock.withLock { storage[key] = value }
	}

	public func remove(for key: CacheKey) {
		_ = lock.withLock { storage.removeValue(forKey: key) }
	}

	public func clearAll() {
		lock.withLock { storage.removeAll() }
	}
}

/// Disabled cache, used when no persistence is desired (e.g., previews or demo mode).
public struct NoOpLocalCache: LocalCache {
	public init() {}
	public func load<T: Decodable & Sendable>(_ type: T.Type, for key: CacheKey) -> T? { nil }
	public func save<T: Encodable & Sendable>(_ value: T, for key: CacheKey) {}
	public func remove(for key: CacheKey) {}
	public func clearAll() {}
}
