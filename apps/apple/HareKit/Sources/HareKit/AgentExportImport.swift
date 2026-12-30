import Foundation
import Synchronization

/// Constants and helpers for Hare's portable agent export format.
public enum AgentExportFormat {
	public static let identifier = "hare.agent-export"
	public static let version = 1

	/// Lowercase, hyphenated filename stem matching the web export filename.
	public static func slug(_ name: String) -> String {
		var bytes: [UInt8] = []
		bytes.reserveCapacity(name.utf8.count)
		var needsHyphen = false
		for byte in name.utf8 {
			let lower: UInt8
			if (byte >= 0x61 && byte <= 0x7A) || (byte >= 0x30 && byte <= 0x39) {
				lower = byte
			} else if byte >= 0x41 && byte <= 0x5A {
				lower = byte + 0x20
			} else {
				needsHyphen = true
				continue
			}
			if needsHyphen, !bytes.isEmpty {
				bytes.append(0x2D)
			}
			needsHyphen = false
			bytes.append(lower)
		}
		return bytes.isEmpty ? "agent" : String(decoding: bytes, as: UTF8.self)
	}
}

/// What an imported definition will enable, in plain terms, before it is applied.
public struct AgentImportPreviewSummary: Codable, Hashable, Sendable {
	public struct Model: Codable, Hashable, Sendable {
		public let id: String
		public let fallbackId: String
		public let reasoningEffort: String

		public init(id: String, fallbackId: String, reasoningEffort: String) {
			self.id = id
			self.fallbackId = fallbackId
			self.reasoningEffort = reasoningEffort
		}
	}

	public struct Voice: Codable, Hashable, Sendable {
		public let enabled: Bool
		public let ttsModel: String
		public let sttModel: String
		public let speaker: String

		public init(enabled: Bool, ttsModel: String, sttModel: String, speaker: String) {
			self.enabled = enabled
			self.ttsModel = ttsModel
			self.sttModel = sttModel
			self.speaker = speaker
		}
	}

	public struct McpServer: Codable, Hashable, Sendable, Identifiable {
		public var id: String { name }
		public let name: String
		public let url: String
		public let approval: String

		public init(name: String, url: String, approval: String) {
			self.name = name
			self.url = url
			self.approval = approval
		}
	}

	public let name: String
	public let model: Model
	public let voice: Voice
	public let tools: [String]
	public let mcpServers: [McpServer]
	public let capabilities: [String]

	public init(
		name: String, model: Model, voice: Voice, tools: [String], mcpServers: [McpServer],
		capabilities: [String]
	) {
		self.name = name
		self.model = model
		self.voice = voice
		self.tools = tools
		self.mcpServers = mcpServers
		self.capabilities = capabilities
	}
}

/// A change an import made while resolving a definition against the live catalog.
public enum AgentImportNotice: Hashable, Sendable {
	case modelSwapped(field: String, from: String, to: String)
	case settingReset(field: String, from: String, to: String)
	case subagentsDropped(count: Int)
	case workflowAgentsDropped(count: Int)
	/// A notice kind added by a newer server, kept so the app can still import the file.
	case unknown(JSONValue)

	/// The same wording the web import preview uses.
	public var displayMessage: String {
		switch self {
		case .modelSwapped(let field, let from, let to):
			"\(field): \(from) is not offered here, using \(to) instead."
		case .settingReset(let field, let from, let to):
			"\(field): \(from) is not available on this model, using \(to) instead."
		case .subagentsDropped(let count):
			"\(count) sub-agent link(s) will be dropped — they belong to another organization."
		case .workflowAgentsDropped(let count):
			"\(count) workflow step(s) will run on the imported agent — the agents they name belong to another organization."
		case .unknown(let value):
			value.jsonString
		}
	}

	private var rawValue: JSONValue {
		switch self {
		case .modelSwapped(let field, let from, let to):
			.object([
				"kind": .string("model-swapped"), "field": .string(field), "from": .string(from),
				"to": .string(to),
			])
		case .settingReset(let field, let from, let to):
			.object([
				"kind": .string("setting-reset"), "field": .string(field), "from": .string(from),
				"to": .string(to),
			])
		case .subagentsDropped(let count):
			.object(["kind": .string("subagents-dropped"), "count": .number(Double(count))])
		case .workflowAgentsDropped(let count):
			.object(["kind": .string("workflow-agents-dropped"), "count": .number(Double(count))])
		case .unknown(let value):
			value
		}
	}

	private static func decode(_ raw: JSONValue) -> AgentImportNotice {
		guard let kind = raw["kind"]?.string else { return .unknown(raw) }
		switch kind {
		case "model-swapped":
			guard let field = raw["field"]?.string, let from = raw["from"]?.string,
				let to = raw["to"]?.string
			else { return .unknown(raw) }
			return .modelSwapped(field: field, from: from, to: to)
		case "setting-reset":
			guard let field = raw["field"]?.string, let from = raw["from"]?.string,
				let to = raw["to"]?.string
			else { return .unknown(raw) }
			return .settingReset(field: field, from: from, to: to)
		case "subagents-dropped":
			guard let count = raw["count"]?.number else { return .unknown(raw) }
			return .subagentsDropped(count: Int(count))
		case "workflow-agents-dropped":
			guard let count = raw["count"]?.number else { return .unknown(raw) }
			return .workflowAgentsDropped(count: Int(count))
		default:
			return .unknown(raw)
		}
	}
}

extension AgentImportNotice: Codable {
	public init(from decoder: any Decoder) throws {
		self = Self.decode(try JSONValue(from: decoder))
	}

	public func encode(to encoder: any Encoder) throws {
		try rawValue.encode(to: encoder)
	}
}

/// `GET /api/v1/orgs/{orgId}/agents/{agentId}/export`.
public struct AgentExportResponse: Codable, Hashable, Sendable {
	public let format: String
	public let version: Int
	public let exportedAt: String
	public let definition: JSONValue
	public let capabilities: [String]
	public let droppedSubAgents: Int
	public let droppedWorkflowAgents: Int
	public let preview: AgentImportPreviewSummary

	public init(
		format: String = AgentExportFormat.identifier, version: Int = AgentExportFormat.version,
		exportedAt: String, definition: JSONValue, capabilities: [String],
		droppedSubAgents: Int, droppedWorkflowAgents: Int, preview: AgentImportPreviewSummary
	) {
		self.format = format
		self.version = version
		self.exportedAt = exportedAt
		self.definition = definition
		self.capabilities = capabilities
		self.droppedSubAgents = droppedSubAgents
		self.droppedWorkflowAgents = droppedWorkflowAgents
		self.preview = preview
	}

	/// The download filename web uses for the same agent.
	public var suggestedFilename: String {
		"\(AgentExportFormat.slug(preview.name)).hare-agent.json"
	}

	private static func makeEncoder(pretty: Bool) -> JSONEncoder {
		let encoder = JSONEncoder()
		encoder.outputFormatting =
			pretty
			? [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
			: [.sortedKeys, .withoutEscapingSlashes]
		return encoder
	}

	private static let prettyEncoder = Mutex(makeEncoder(pretty: true))
	private static let compactEncoder = Mutex(makeEncoder(pretty: false))

	/// The export file text, suitable for copying, sharing or writing to disk.
	public func encodedJSONString(pretty: Bool = true) throws -> String {
		// `Mutex` cannot be copied, so each branch locks its own.
		let data =
			try pretty
			? Self.prettyEncoder.withLock { try $0.encode(self) }
			: Self.compactEncoder.withLock { try $0.encode(self) }
		return String(decoding: data, as: UTF8.self)
	}
}

/// `POST /api/v1/orgs/{orgId}/agents/import/preview`.
public struct AgentImportPreviewResponse: Codable, Hashable, Sendable {
	public let definition: JSONValue
	public let notices: [AgentImportNotice]
	public let capabilities: [String]
	public let preview: AgentImportPreviewSummary

	public init(
		definition: JSONValue, notices: [AgentImportNotice], capabilities: [String],
		preview: AgentImportPreviewSummary
	) {
		self.definition = definition
		self.notices = notices
		self.capabilities = capabilities
		self.preview = preview
	}
}

/// `POST /api/v1/orgs/{orgId}/agents/import`.
public struct AgentImportResponse: Codable, Hashable, Sendable {
	public let id: String
	public let definition: JSONValue
	public let notices: [AgentImportNotice]
	public let capabilities: [String]
	public let preview: AgentImportPreviewSummary

	public init(
		id: String, definition: JSONValue, notices: [AgentImportNotice], capabilities: [String],
		preview: AgentImportPreviewSummary
	) {
		self.id = id
		self.definition = definition
		self.notices = notices
		self.capabilities = capabilities
		self.preview = preview
	}
}
