import Foundation

/// A file part carried inside a `UIMessage` (`{ "type": "file", "url", "mediaType", "filename" }`).
public struct FileAttachment: Hashable, Sendable, Codable {
	public let url: String
	public let mediaType: String
	public let filename: String?

	public init(url: String, mediaType: String, filename: String? = nil) {
		self.url = url
		self.mediaType = mediaType
		self.filename = filename
	}

	public var json: JSONValue {
		var object: [String: JSONValue] = [
			"type": "file",
			"url": .string(url),
			"mediaType": .string(mediaType),
		]
		if let filename, !filename.isEmpty {
			object["filename"] = .string(filename)
		}
		return .object(object)
	}
}

/// Metadata returned by `POST /api/v1/orgs/{orgId}/agents/{agentId}/files`.
public struct UploadedFile: Identifiable, Hashable, Sendable, Codable {
	public let id: String
	public let filename: String
	public let mediaType: String
	public let size: Int
	public let url: String
	public let workspacePath: String
	public let createdAt: String

	public init(
		id: String, filename: String, mediaType: String, size: Int, url: String,
		workspacePath: String, createdAt: String
	) {
		self.id = id
		self.filename = filename
		self.mediaType = mediaType
		self.size = size
		self.url = url
		self.workspacePath = workspacePath
		self.createdAt = createdAt
	}

	public var fileAttachment: FileAttachment {
		FileAttachment(url: url, mediaType: mediaType, filename: filename)
	}
}

/// A file staged in the chat composer before upload.
public struct PendingAttachment: Identifiable, Hashable, Sendable {
	public let id: UUID
	public let filename: String
	public let mediaType: String
	public let data: Data

	public init(id: UUID = UUID(), filename: String, mediaType: String, data: Data) {
		self.id = id
		self.filename = filename
		self.mediaType = mediaType
		self.data = data
	}

	public var size: Int { data.count }
	public var isImage: Bool { mediaType.hasPrefix("image/") }
}

public enum AttachmentError: LocalizedError, Equatable {
	case emptyFile(String)
	case tooLarge(filename: String, maxBytes: Int)
	case tooManyFiles(max: Int)
	case unsupportedType(String)
	case uploadUnavailable
	case invalidURL

	public var errorDescription: String? {
		switch self {
		case .emptyFile(let name):
			"\"\(name)\" is empty."
		case .tooLarge(let name, let maxBytes):
			"\"\(name)\" exceeds the \(AttachmentLimits.formatSize(maxBytes)) limit."
		case .tooManyFiles(let max):
			"You can attach up to \(max) files per message."
		case .unsupportedType(let name):
			"Unsupported file type for \"\(name)\". Attach images, PDFs, audio, or text/code/JSON/CSV files."
		case .uploadUnavailable:
			"File upload is not available for this session."
		case .invalidURL:
			"Invalid attachment URL."
		}
	}
}

/// Client-side attachment limits and MIME helpers matching `packages/kit/src/files.ts`.
public enum AttachmentLimits {
	public static let maxBytes = 10 * 1024 * 1024
	public static let maxPerMessage = 5

	private static let allowedMediaTypes: Set<String> = [
		"image/png", "image/jpeg", "image/webp", "image/gif",
		"application/pdf",
		"audio/mpeg", "audio/wav", "audio/mp4", "audio/webm", "audio/ogg", "audio/aac",
		"text/plain", "text/markdown", "text/csv", "text/tab-separated-values",
		"text/xml", "text/css", "text/html", "text/javascript", "text/typescript",
		"text/x-python", "text/x-sh", "text/yaml", "text/x-yaml", "text/sql", "text/x-sql",
		"text/x-c", "text/x-c++", "text/x-java", "text/x-go", "text/x-rust", "text/x-swift",
		"application/json", "application/ld+json", "application/xml",
		"application/javascript", "application/typescript",
		"application/yaml", "application/x-yaml", "application/toml",
		"application/sql", "application/x-ndjson",
	]

	private static let aliases: [String: String] = [
		"image/jpg": "image/jpeg",
		"audio/mp3": "audio/mpeg",
		"audio/x-wav": "audio/wav",
		"audio/x-m4a": "audio/mp4",
		"text/x-markdown": "text/markdown",
		"application/x-javascript": "text/javascript",
		"text/json": "application/json",
		"application/csv": "text/csv",
	]

	private static let extensionMediaTypes: [String: String] = [
		"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg",
		"webp": "image/webp", "gif": "image/gif",
		"pdf": "application/pdf",
		"mp3": "audio/mpeg", "wav": "audio/wav", "m4a": "audio/mp4",
		"ogg": "audio/ogg", "aac": "audio/aac",
		"txt": "text/plain", "log": "text/plain",
		"md": "text/markdown", "markdown": "text/markdown",
		"csv": "text/csv", "tsv": "text/tab-separated-values",
		"json": "application/json", "jsonl": "application/x-ndjson", "ndjson": "application/x-ndjson",
		"xml": "application/xml", "yaml": "application/yaml", "yml": "application/yaml",
		"toml": "application/toml", "sql": "application/sql",
		"js": "text/javascript", "jsx": "text/javascript", "mjs": "text/javascript", "cjs": "text/javascript",
		"ts": "text/typescript", "tsx": "text/typescript",
		"py": "text/x-python", "sh": "text/x-sh", "bash": "text/x-sh", "zsh": "text/x-sh",
		"css": "text/css", "html": "text/html", "htm": "text/html",
		"c": "text/x-c", "h": "text/x-c", "cc": "text/x-c++", "cpp": "text/x-c++", "hpp": "text/x-c++",
		"java": "text/x-java", "go": "text/x-go", "rs": "text/x-rust", "swift": "text/x-swift",
	]

	public static func normalizeMediaType(_ raw: String?) -> String {
		guard let raw else { return "" }
		let base = raw.split(separator: ";", maxSplits: 1).first?
			.trimmingCharacters(in: .whitespacesAndNewlines)
			.lowercased() ?? ""
		return aliases[base] ?? base
	}

	public static func resolveMediaType(filename: String?, declaredMediaType: String?) -> String? {
		let declared = normalizeMediaType(declaredMediaType)
		let ext = filename.map { URL(fileURLWithPath: $0).pathExtension.lowercased() } ?? ""
		if !declared.isEmpty, declared != "application/octet-stream" {
			if allowedMediaTypes.contains(declared) { return declared }
			if declared == "video/mp2t", let byExt = extensionMediaTypes[ext] { return byExt }
			return nil
		}
		guard let inferred = extensionMediaTypes[ext], allowedMediaTypes.contains(inferred) else { return nil }
		return inferred
	}

	public static func sanitizeFilename(_ raw: String?, mediaType: String) -> String {
		let leaf = (raw ?? "")
			.replacingOccurrences(of: "\\", with: "/")
			.split(separator: "/")
			.last
			.map(String.init)?
			.filter { scalar in
				!scalar.unicodeScalars.contains { $0.value < 0x20 || $0.value == 0x7F }
			}
			.replacingOccurrences(of: "\"", with: "")
			.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
		if leaf.isEmpty || leaf == "." || leaf == ".." {
			let ext = defaultExtension(for: mediaType)
			return "attachment.\(ext)"
		}
		return String(leaf.prefix(120))
	}

	public static func defaultExtension(for mediaType: String) -> String {
		switch normalizeMediaType(mediaType) {
		case "image/png": "png"
		case "image/jpeg": "jpg"
		case "image/webp": "webp"
		case "image/gif": "gif"
		case "application/pdf": "pdf"
		case "audio/mpeg": "mp3"
		case "audio/wav": "wav"
		case "audio/mp4": "m4a"
		case "text/markdown": "md"
		case "text/csv": "csv"
		case "application/json": "json"
		case "text/plain": "txt"
		default: "bin"
		}
	}

	public static func formatSize(_ bytes: Int) -> String {
		guard bytes >= 0 else { return "0 B" }
		if bytes < 1024 { return "\(bytes) B" }
		if bytes < 1024 * 1024 {
			let kb = Double(bytes) / 1024
			return kb >= 100 ? "\(Int(kb.rounded())) KB" : String(format: "%.1f KB", kb)
		}
		let mb = Double(bytes) / (1024 * 1024)
		return mb >= 100 ? "\(Int(mb.rounded())) MB" : String(format: "%.1f MB", mb)
	}

	public static func decodeDataURL(_ raw: String) -> (data: Data, mediaType: String)? {
		guard raw.hasPrefix("data:"), let comma = raw.firstIndex(of: ",") else { return nil }
		let header = String(raw[raw.index(raw.startIndex, offsetBy: 5)..<comma])
		let payload = String(raw[raw.index(after: comma)...])
		let isBase64 = header.lowercased().hasSuffix(";base64")
		let rawType = isBase64 ? String(header.dropLast(7)) : header
		let mediaType = normalizeMediaType(rawType).isEmpty ? "text/plain" : normalizeMediaType(rawType)
		if isBase64 {
			guard let data = Data(base64Encoded: payload, options: .ignoreUnknownCharacters) else { return nil }
			return (data, mediaType)
		}
		guard let decoded = payload.removingPercentEncoding else { return nil }
		return (Data(decoded.utf8), mediaType)
	}
}

/// Builds a `multipart/form-data` HTTP body for binary file uploads.
struct MultipartFormData: Sendable {
	let boundary: String
	private var body = Data()

	init(boundary: String = "hare-boundary-\(UUID().uuidString)") {
		self.boundary = boundary
	}

	var contentType: String {
		"multipart/form-data; boundary=\(boundary)"
	}

	mutating func addField(name: String, value: String) {
		body.append(Data("--\(boundary)\r\n".utf8))
		body.append(Data("Content-Disposition: form-data; name=\"\(Self.escapeQuotes(name))\"\r\n\r\n".utf8))
		body.append(Data("\(value)\r\n".utf8))
	}

	mutating func addFile(name: String, filename: String, mediaType: String, data: Data) {
		body.append(Data("--\(boundary)\r\n".utf8))
		body.append(Data(
			"Content-Disposition: form-data; name=\"\(Self.escapeQuotes(name))\"; filename=\"\(Self.escapeQuotes(filename))\"\r\n"
				.utf8))
		body.append(Data("Content-Type: \(mediaType)\r\n\r\n".utf8))
		body.append(data)
		body.append(Data("\r\n".utf8))
	}

	func finalize() -> Data {
		var finalized = body
		finalized.append(Data("--\(boundary)--\r\n".utf8))
		return finalized
	}

	private static func escapeQuotes(_ raw: String) -> String {
		raw.replacingOccurrences(of: "\\", with: "\\\\")
			.replacingOccurrences(of: "\"", with: "\\\"")
			.replacingOccurrences(of: "\r", with: "")
			.replacingOccurrences(of: "\n", with: "")
	}
}
