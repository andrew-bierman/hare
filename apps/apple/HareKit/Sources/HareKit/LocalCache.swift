import CryptoKit
import Dependencies
import Foundation
import Sharing
import Synchronization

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
		case .agents(let orgID): "agents-\(sha256Hex(orgID)).json"
		case .activity(let orgID): "activity-\(sha256Hex(orgID)).json"
		case .chatSession(let orgID, let agentID): "chat-\(sha256Hex("\(orgID)/\(agentID)")).json"
		}
	}
}

private let hexDigits: [UInt8] = Array("0123456789abcdef".utf8)

func sha256Hex(_ input: String) -> String {
	let digest: SHA256.Digest =
		input.utf8.withContiguousStorageIfAvailable { buffer in
			SHA256.hash(data: UnsafeRawBufferPointer(buffer))
		} ?? SHA256.hash(data: Data(input.utf8))
	return String(unsafeUninitializedCapacity: 64) { buffer in
		var index = 0
		for byte in digest {
			buffer[index] = hexDigits[Int(byte >> 4)]
			buffer[index + 1] = hexDigits[Int(byte & 0x0F)]
			index += 2
		}
		return index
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

/// Synchronous-read local cache for stale-while-revalidate hydration.
public protocol LocalCache: Sendable {
	func load<T: Codable & Sendable>(_ type: T.Type, for key: CacheKey) -> T?
	func save<T: Codable & Sendable>(_ value: T, for key: CacheKey)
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

/// `swift-sharing` (`.fileStorage`) backed local cache, scoped per server `baseURL` and schema version.
/// Reads hydrate synchronously from `FileStorage` so `@MainActor` models render without a blank loading
/// frame; `Sharing` handles thread-safe locking, atomic writes, and in-memory test isolation.
public final class SharingLocalCache: LocalCache, Sendable {
	public static let schemaVersion = 1

	private static func makeISO8601Decoder() -> JSONDecoder {
		let decoder = JSONDecoder()
		decoder.dateDecodingStrategy = .custom { decoder in
			let container = try decoder.singleValueContainer()
			let raw = try container.decode(String.self)
			guard let date = HareISO8601.parseDateTime(raw) else {
				throw DecodingError.dataCorruptedError(
					in: container,
					debugDescription: "Invalid ISO-8601 date: \(raw)"
				)
			}
			return date
		}
		return decoder
	}

	private static func makeISO8601Encoder() -> JSONEncoder {
		let encoder = JSONEncoder()
		encoder.dateEncodingStrategy = .custom { date, encoder in
			var container = encoder.singleValueContainer()
			try container.encode(HareISO8601.formatDateTime(date))
		}
		return encoder
	}

	private static let sharedDecoder = Mutex(makeISO8601Decoder())
	private static let sharedEncoder = Mutex(makeISO8601Encoder())

	private struct Entry: Sendable {
		let shared: any Sendable
		let clear: @Sendable () -> Void
	}

	public let directory: URL
	private let fileStorage: FileStorage
	private let isFileSystem: Bool
	private let entries = LockIsolated<[CacheKey: Entry]>([:])

	public convenience init(baseURL: URL) {
		let cachesRoot = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
			?? FileManager.default.temporaryDirectory
		let originHash = sha256Hex(baseURL.absoluteString)
		let dir = cachesRoot
			.appending(path: "com.biermancollective.hare", directoryHint: .isDirectory)
			.appending(path: "cache", directoryHint: .isDirectory)
			.appending(path: originHash, directoryHint: .isDirectory)
			.appending(path: "v\(Self.schemaVersion)", directoryHint: .isDirectory)
		self.init(directory: dir, fileStorage: .fileSystem, isFileSystem: true)
	}

	public convenience init(directory: URL) {
		self.init(directory: directory, fileStorage: .fileSystem, isFileSystem: true)
	}

	/// Isolated in-memory cache backed by `Sharing`'s `FileStorage.inMemory`, for unit tests.
	public static func inMemory() -> SharingLocalCache {
		let virtualDir = URL(filePath: "/hare-in-memory-cache/\(UUID().uuidString)", directoryHint: .isDirectory)
		return SharingLocalCache(directory: virtualDir, fileStorage: .inMemory, isFileSystem: false)
	}

	private init(directory: URL, fileStorage: FileStorage, isFileSystem: Bool) {
		self.directory = directory
		self.fileStorage = fileStorage
		self.isFileSystem = isFileSystem
	}

	public func load<T: Codable & Sendable>(_ type: T.Type, for key: CacheKey) -> T? {
		shared(T.self, for: key).wrappedValue
	}

	public func save<T: Codable & Sendable>(_ value: T, for key: CacheKey) {
		shared(T.self, for: key).withLock { $0 = value }
	}

	public func remove(for key: CacheKey) {
		if isFileSystem {
			_ = entries.withValue { $0.removeValue(forKey: key) }
			try? FileManager.default.removeItem(at: fileURL(for: key))
		} else {
			let entry = entries.withValue { $0.removeValue(forKey: key) }
			entry?.clear()
		}
	}

	public func clearAll() {
		if isFileSystem {
			// Drop all Shared instances first so FileStorageKey cancels its DispatchSource
			// before we delete the directory (otherwise `.delete` recreates an empty file).
			entries.withValue { $0.removeAll() }
			try? FileManager.default.removeItem(at: directory)
		} else {
			let all = entries.withValue { dict in
				let values = Array(dict.values)
				dict.removeAll()
				return values
			}
			for entry in all {
				entry.clear()
			}
		}
	}

	private func shared<T: Codable & Sendable>(_ type: T.Type, for key: CacheKey) -> Shared<T?> {
		entries.withValue { dict in
			if let existing = dict[key]?.shared as? Shared<T?> {
				return existing
			}
			let url = fileURL(for: key)
			let dir = directory
			let storage = fileStorage
			let removeOnCorrupt = isFileSystem
			let decode: @Sendable (Data) throws -> T? = { data in
				guard let envelope = Self.sharedDecoder.withLock({ try? $0.decode(CacheEnvelope<T>.self, from: data) }),
					envelope.schemaVersion == Self.schemaVersion
				else {
					if removeOnCorrupt {
						try? FileManager.default.removeItem(at: url)
					}
					return nil
				}
				return envelope.value
			}
			let encode: @Sendable (T?) throws -> Data = { value in
				guard let value else { return Data() }
				if removeOnCorrupt {
					try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
				}
				let envelope = CacheEnvelope(schemaVersion: Self.schemaVersion, savedAt: Date(), value: value)
				return try Self.sharedEncoder.withLock { try $0.encode(envelope) }
			}
			let box = withDependencies {
				$0.defaultFileStorage = storage
			} operation: {
				Shared<T?>(wrappedValue: nil, .fileStorage(url, decode: decode, encode: encode))
			}
			dict[key] = Entry(shared: box, clear: { box.withLock { $0 = nil } })
			return box
		}
	}

	private func fileURL(for key: CacheKey) -> URL {
		directory.appending(path: key.fileName, directoryHint: .notDirectory)
	}
}

/// Disabled cache, used when no persistence is desired (e.g., previews or demo mode).
public struct NoOpLocalCache: LocalCache {
	public init() {}
	public func load<T: Codable & Sendable>(_ type: T.Type, for key: CacheKey) -> T? { nil }
	public func save<T: Codable & Sendable>(_ value: T, for key: CacheKey) {}
	public func remove(for key: CacheKey) {}
	public func clearAll() {}
}
