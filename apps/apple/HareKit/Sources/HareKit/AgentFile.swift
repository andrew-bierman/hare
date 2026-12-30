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
		guard let raw, !raw.isEmpty else { return "" }
		let utf8 = raw.utf8
		let end = utf8.firstIndex(of: 0x3B) ?? utf8.endIndex
		var isASCII = true
		var probe = utf8.startIndex
		while probe < end {
			if utf8[probe] >= 0x80 {
				isASCII = false
				break
			}
			probe = utf8.index(after: probe)
		}
		if isASCII {
			var start = utf8.startIndex
			var trimEnd = end
			while start < trimEnd, isASCIIWhitespace(utf8[start]) {
				start = utf8.index(after: start)
			}
			while trimEnd > start {
				let prev = utf8.index(before: trimEnd)
				guard isASCIIWhitespace(utf8[prev]) else { break }
				trimEnd = prev
			}
			guard start < trimEnd else { return "" }
			let base = lowercaseASCIISlice(raw, utf8: utf8, start: start, end: trimEnd)
			return aliases[base] ?? base
		}
		let base = raw[utf8.startIndex..<end]
			.trimmingCharacters(in: .whitespacesAndNewlines)
			.lowercased()
		return aliases[base] ?? base
	}

	public static func resolveMediaType(filename: String?, declaredMediaType: String?) -> String? {
		let declared = normalizeMediaType(declaredMediaType)
		let ext = filename.map(pathExtension(of:)) ?? ""
		if !declared.isEmpty, declared != "application/octet-stream" {
			if allowedMediaTypes.contains(declared) { return declared }
			if declared == "video/mp2t", let byExt = extensionMediaTypes[ext] { return byExt }
			return nil
		}
		guard let inferred = extensionMediaTypes[ext], allowedMediaTypes.contains(inferred) else { return nil }
		return inferred
	}

	public static func sanitizeFilename(_ raw: String?, mediaType: String) -> String {
		guard let raw, !raw.isEmpty else {
			return "attachment.\(defaultExtension(for: mediaType))"
		}
		let utf8 = raw.utf8
		var end = utf8.endIndex
		while end > utf8.startIndex {
			let prev = utf8.index(before: end)
			let b = utf8[prev]
			guard b == 0x2F || b == 0x5C else { break }
			end = prev
		}
		var leafStart = end
		while leafStart > utf8.startIndex {
			let prev = utf8.index(before: leafStart)
			let b = utf8[prev]
			if b == 0x2F || b == 0x5C { break }
			leafStart = prev
		}
		let rawLeaf = raw[leafStart..<end]
		var cleaned = ""
		cleaned.reserveCapacity(rawLeaf.utf8.count)
		for ch in rawLeaf {
			guard ch != "\"" else { continue }
			if ch.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7F }) {
				continue
			}
			cleaned.append(ch)
		}
		let leaf = cleaned.trimmingCharacters(in: .whitespacesAndNewlines)
		if leaf.isEmpty || leaf == "." || leaf == ".." {
			return "attachment.\(defaultExtension(for: mediaType))"
		}
		return leaf.count <= 120 ? leaf : String(leaf.prefix(120))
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
			if kb >= 100 { return "\(Int(kb.rounded())) KB" }
			let tenths = Int((kb * 10).rounded())
			return "\(tenths / 10).\(tenths % 10) KB"
		}
		let mb = Double(bytes) / (1024 * 1024)
		if mb >= 100 { return "\(Int(mb.rounded())) MB" }
		let tenths = Int((mb * 10).rounded())
		return "\(tenths / 10).\(tenths % 10) MB"
	}

	public static func decodeDataURL(_ raw: String) -> (data: Data, mediaType: String)? {
		guard raw.hasPrefix("data:") else { return nil }
		let utf8 = raw.utf8
		guard let comma = utf8.firstIndex(of: 0x2C) else { return nil }
		let headerStart = utf8.index(utf8.startIndex, offsetBy: 5)
		let headerSlice = utf8[headerStart..<comma]
		let isBase64 = hasBase64Suffix(headerSlice)
		let typeEnd = isBase64 ? utf8.index(comma, offsetBy: -7) : comma
		let rawType = typeEnd > headerStart ? String(raw[headerStart..<typeEnd]) : ""
		let normalized = normalizeMediaType(rawType)
		let mediaType = normalized.isEmpty ? "text/plain" : normalized
		let payloadStart = utf8.index(after: comma)
		if isBase64 {
			let payloadOffset = utf8.distance(from: utf8.startIndex, to: payloadStart)
			let payloadCount = utf8.count - payloadOffset
			let decoded: Data?
			if let fastResult = utf8.withContiguousStorageIfAvailable({ buffer -> Data? in
				guard payloadCount > 0, let base = buffer.baseAddress else { return Data() }
				let slice = Data(
					bytesNoCopy: UnsafeMutableRawPointer(mutating: base.advanced(by: payloadOffset)),
					count: payloadCount,
					deallocator: .none
				)
				return Data(base64Encoded: slice, options: .ignoreUnknownCharacters)
			}) {
				decoded = fastResult
			} else {
				decoded = Data(base64Encoded: Data(utf8[payloadStart...]), options: .ignoreUnknownCharacters)
			}
			guard let decoded else { return nil }
			return (decoded, mediaType)
		}
		guard let decoded = String(raw[payloadStart...]).removingPercentEncoding else { return nil }
		return (Data(decoded.utf8), mediaType)
	}

	private static let base64SuffixBytes: [UInt8] = Array(";base64".utf8)

	private static func isASCIIWhitespace(_ b: UInt8) -> Bool {
		b == 0x20 || (b >= 0x09 && b <= 0x0D)
	}

	private static func hasBase64Suffix(_ slice: String.UTF8View.SubSequence) -> Bool {
		guard slice.count >= base64SuffixBytes.count else { return false }
		var idx = slice.index(slice.endIndex, offsetBy: -base64SuffixBytes.count)
		for expected in base64SuffixBytes {
			let b = slice[idx]
			let lower = (b >= 0x41 && b <= 0x5A) ? (b + 0x20) : b
			if lower != expected { return false }
			idx = slice.index(after: idx)
		}
		return true
	}

	private static func lowercaseASCIISlice(
		_ raw: String, utf8: String.UTF8View, start: String.Index, end: String.Index
	) -> String {
		var hasUppercase = false
		var p = start
		while p < end {
			let b = utf8[p]
			if b >= 0x41 && b <= 0x5A {
				hasUppercase = true
				break
			}
			p = utf8.index(after: p)
		}
		if !hasUppercase {
			return (start == utf8.startIndex && end == utf8.endIndex) ? raw : String(raw[start..<end])
		}
		var lower: [UInt8] = []
		lower.reserveCapacity(utf8.distance(from: start, to: end))
		p = start
		while p < end {
			let b = utf8[p]
			lower.append((b >= 0x41 && b <= 0x5A) ? (b + 0x20) : b)
			p = utf8.index(after: p)
		}
		return String(decoding: lower, as: UTF8.self)
	}

	private static func pathExtension(of filename: String) -> String {
		let utf8 = filename.utf8
		var end = utf8.endIndex
		while end > utf8.startIndex {
			let prev = utf8.index(before: end)
			guard utf8[prev] == 0x2F else { break }
			end = prev
		}
		guard end > utf8.startIndex else { return "" }
		var leafStart = end
		while leafStart > utf8.startIndex {
			let prev = utf8.index(before: leafStart)
			if utf8[prev] == 0x2F { break }
			leafStart = prev
		}
		var dot = end
		var foundDot = false
		while dot > leafStart {
			let prev = utf8.index(before: dot)
			if utf8[prev] == 0x2E {
				dot = prev
				foundDot = true
				break
			}
			dot = prev
		}
		guard foundDot, dot > leafStart else { return "" }
		let extStart = utf8.index(after: dot)
		guard extStart < end else { return "" }
		var isASCII = true
		var p = extStart
		while p < end {
			if utf8[p] >= 0x80 {
				isASCII = false
				break
			}
			p = utf8.index(after: p)
		}
		if isASCII {
			return lowercaseASCIISlice(filename, utf8: utf8, start: extStart, end: end)
		}
		return filename[extStart..<end].lowercased()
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
		let escapedName = Self.escapeQuotes(name)
		body.reserveCapacity(body.count + boundary.utf8.count + escapedName.utf8.count + value.utf8.count + 64)
		appendUTF8("--")
		appendUTF8(boundary)
		appendUTF8("\r\nContent-Disposition: form-data; name=\"")
		appendUTF8(escapedName)
		appendUTF8("\"\r\n\r\n")
		appendUTF8(value)
		appendUTF8("\r\n")
	}

	mutating func addFile(name: String, filename: String, mediaType: String, data: Data) {
		let escapedName = Self.escapeQuotes(name)
		let escapedFilename = Self.escapeQuotes(filename)
		// Pre-allocate for the file payload plus headers and the eventual closing boundary.
		body.reserveCapacity(
			body.count + data.count + boundary.utf8.count * 2 + escapedName.utf8.count
				+ escapedFilename.utf8.count + mediaType.utf8.count + 128
		)
		appendUTF8("--")
		appendUTF8(boundary)
		appendUTF8("\r\nContent-Disposition: form-data; name=\"")
		appendUTF8(escapedName)
		appendUTF8("\"; filename=\"")
		appendUTF8(escapedFilename)
		appendUTF8("\"\r\nContent-Type: ")
		appendUTF8(mediaType)
		appendUTF8("\r\n\r\n")
		body.append(data)
		appendUTF8("\r\n")
	}

	mutating func finalize() -> Data {
		appendUTF8("--")
		appendUTF8(boundary)
		appendUTF8("--\r\n")
		var finalized = Data()
		swap(&finalized, &body)
		return finalized
	}

	private mutating func appendUTF8(_ string: String) {
		body.append(contentsOf: string.utf8)
	}

	private static func escapeQuotes(_ raw: String) -> String {
		guard raw.utf8.contains(where: { $0 == 0x5C || $0 == 0x22 || $0 == 0x0D || $0 == 0x0A }) else {
			return raw
		}
		var out: [UInt8] = []
		out.reserveCapacity(raw.utf8.count + 4)
		for b in raw.utf8 {
			switch b {
			case 0x5C:
				out.append(0x5C)
				out.append(0x5C)
			case 0x22:
				out.append(0x5C)
				out.append(0x22)
			case 0x0D, 0x0A:
				continue
			default:
				out.append(b)
			}
		}
		return String(decoding: out, as: UTF8.self)
	}
}
