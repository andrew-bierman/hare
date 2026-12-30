import Foundation

/// An AI SDK `UIMessage`: what the agent stores and streams. Parts stay JSON so nothing the app doesn't
/// know is dropped; `UIPart` reads them for display.
public struct UIMessage: Identifiable, Hashable, Sendable, Codable {
	public enum Role: String, Codable, Sendable {
		case system, user, assistant
	}

	public var id: String
	public var role: Role
	public var metadata: JSONValue?
	public var parts: [JSONValue]

	public init(id: String, role: Role, metadata: JSONValue? = nil, parts: [JSONValue]) {
		self.id = id
		self.role = role
		self.metadata = metadata
		self.parts = parts
	}

	/// Decodes a `UIMessage` directly from an already-parsed `JSONValue` without re-serializing through JSON.
	public init?(json: JSONValue) {
		guard case .object(let object) = json,
			let id = object["id"]?.string,
			let roleRaw = object["role"]?.string,
			let role = Role(rawValue: roleRaw),
			let parts = object["parts"]?.array
		else { return nil }
		let metadata: JSONValue? = if let raw = object["metadata"], raw != .null { raw } else { nil }
		self.init(id: id, role: role, metadata: metadata, parts: parts)
	}

	/// A user message with optional text and file parts, as the chat sends it.
	public static func user(
		_ text: String, files: [FileAttachment] = [], id: String = UUID().uuidString.lowercased()
	) -> UIMessage {
		var parts: [JSONValue] = []
		if !text.isEmpty {
			parts.append(["type": "text", "text": .string(text)])
		}
		for file in files {
			parts.append(file.json)
		}
		if parts.isEmpty {
			parts.append(["type": "text", "text": ""])
		}
		return UIMessage(id: id, role: .user, parts: parts)
	}

	/// The message as JSON, keys absent where the AI SDK leaves them undefined.
	public var json: JSONValue {
		var object: [String: JSONValue] = ["id": .string(id), "role": .string(role.rawValue), "parts": .array(parts)]
		object["metadata"] = metadata
		return .object(object)
	}

	/// The message's text parts joined, for copying.
	public var text: String {
		var first: String?
		var joined: String?
		for part in parts where part["type"]?.string == "text" {
			guard let text = part["text"]?.string else { continue }
			if joined != nil {
				joined!.append("\n\n")
				joined!.append(text)
			} else if let existing = first {
				var combined = existing
				combined.reserveCapacity(existing.utf8.count + text.utf8.count + 2)
				combined.append("\n\n")
				combined.append(text)
				joined = combined
			} else {
				first = text
			}
		}
		return joined ?? first ?? ""
	}

	/// The message's file attachment parts, in display order.
	public var fileParts: [FileAttachment] {
		parts.compactMap { part in
			guard part["type"]?.string == "file",
				let url = part["url"]?.string,
				let mediaType = part["mediaType"]?.string
			else { return nil }
			return FileAttachment(url: url, mediaType: mediaType, filename: part["filename"]?.string)
		}
	}

	public var uiParts: [UIPart] {
		parts.map(UIPart.init)
	}
}

/// A message part as the chat shows it. Anything unrecognized is `.unknown` with its raw JSON, never dropped.
public enum UIPart: Hashable, Sendable {
	case text(String, streaming: Bool)
	case reasoning(String, streaming: Bool)
	case tool(ToolPart)
	case stepStart
	/// A `data-*` part: hare notices and other typed custom data.
	case data(name: String, data: JSONValue)
	case file(url: String, mediaType: String, filename: String?)
	case source(url: String?, title: String?)
	case unknown(type: String, raw: JSONValue)

	public struct ToolPart: Hashable, Sendable {
		public let name: String
		public let toolCallId: String
		public let state: String
		public let input: JSONValue?
		public let output: JSONValue?
		public let errorText: String?
		/// `part.approval`: `id` to answer with, and `approved` once answered.
		public var approval: JSONValue? = nil

		/// Tool name for sandboxed code execution (`CODE_EXECUTION_TOOL_NAME` in `@hare/definition`).
		public static let codeExecutionToolName = "execute"

		/// Waiting for the member to approve or deny the call.
		public var needsApproval: Bool { state == "approval-requested" }

		/// Parsed status when this tool part is a finished `execute` code run, else `nil`.
		public var codeRun: CodeRunOutput? {
			guard state == "output-available", name == Self.codeExecutionToolName,
				let statusRaw = output?["status"]?.string,
				let status = CodeRunOutput.Status(rawValue: statusRaw),
				let executionId = output?["executionId"]?.string, !executionId.isEmpty
			else { return nil }
			return CodeRunOutput(status: status, executionId: executionId)
		}

		/// True when a sandboxed code run paused on a tool call awaiting member approval.
		public var isPausedCodeRun: Bool { codeRun?.status == .paused }

		/// Effective badge state: reflects a code run's own status, since its AI SDK part reads `output-available`.
		public var effectiveState: String {
			switch codeRun?.status {
			case .paused: "approval-requested"
			case .rejected: "output-denied"
			case .error: "output-error"
			case .completed, nil: state
			}
		}

		/// The member's answer, once given: true approved, false denied.
		public var approved: Bool? {
			if state == "output-denied" { return false }
			return approval?["approved"]?.bool
		}

		public var isFinished: Bool {
			switch state {
			case "output-available", "output-error", "output-denied": true
			default: false
			}
		}
	}

	public init(_ json: JSONValue) {
		let type = json["type"]?.string ?? ""
		switch type {
		case "text":
			guard let text = json["text"]?.string else { self = .unknown(type: type, raw: json); return }
			self = .text(text, streaming: json["state"]?.string == "streaming")
		case "reasoning":
			guard let text = json["text"]?.string else { self = .unknown(type: type, raw: json); return }
			self = .reasoning(text, streaming: json["state"]?.string == "streaming")
		case "step-start":
			self = .stepStart
		case _ where type == "dynamic-tool" || type.hasPrefix("tool-"):
			guard let id = json["toolCallId"]?.string, let state = json["state"]?.string else {
				self = .unknown(type: type, raw: json)
				return
			}
			let name = type == "dynamic-tool" ? json["toolName"]?.string ?? "tool" : String(type.dropFirst(5))
			self = .tool(ToolPart(
				name: name, toolCallId: id, state: state, input: json["input"], output: json["output"],
				errorText: json["errorText"]?.string, approval: json["approval"]
			))
		case _ where type.hasPrefix("data-"):
			self = .data(name: String(type.dropFirst(5)), data: json["data"] ?? .null)
		case "file":
			guard let url = json["url"]?.string, let mediaType = json["mediaType"]?.string else {
				self = .unknown(type: type, raw: json)
				return
			}
			self = .file(url: url, mediaType: mediaType, filename: json["filename"]?.string)
		case "source-url", "source-document":
			self = .source(url: json["url"]?.string, title: json["title"]?.string)
		default:
			self = .unknown(type: type, raw: json)
		}
	}

	/// Strips a leading `tool_<alphanumeric server id>_` MCP prefix without allocating a regex.
	private static func stripToolPrefix(_ name: String) -> Substring {
		guard name.hasPrefix("tool_") else { return name[...] }
		let utf8 = name.utf8
		var idx = utf8.index(utf8.startIndex, offsetBy: 5)
		let serverStart = idx
		while idx < utf8.endIndex {
			let byte = utf8[idx]
			let isASCIIAlnum = (byte >= 0x30 && byte <= 0x39)
				|| (byte >= 0x41 && byte <= 0x5A)
				|| (byte >= 0x61 && byte <= 0x7A)
			if isASCIIAlnum {
				utf8.formIndex(after: &idx)
			} else {
				break
			}
		}
		guard idx > serverStart, idx < utf8.endIndex, utf8[idx] == 0x5F else {
			return name[...]
		}
		let afterUnderscore = utf8.index(after: idx)
		return name[afterUnderscore...]
	}

	/// A tool's display name: no `tool_<server id>_` MCP prefix, spaces for underscores (as the web chat).
	public static func toolTitle(_ name: String) -> String {
		let stripped = stripToolPrefix(name)
		let utf8 = stripped.utf8
		guard utf8.contains(0x5F) else { return String(stripped) }
		var out: [UInt8] = []
		out.reserveCapacity(utf8.count)
		for byte in utf8 {
			out.append(byte == 0x5F ? 0x20 : byte)
		}
		return String(decoding: out, as: UTF8.self)
	}
}
