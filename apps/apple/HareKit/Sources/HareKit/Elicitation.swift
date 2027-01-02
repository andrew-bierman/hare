import Foundation

/// Member response action to an MCP elicitation prompt (`packages/definition/src/elicitation.ts`).
public enum ElicitationAction: String, Codable, Hashable, Sendable {
	case accept
	case decline
	case cancel
}

/// One selectable option for a `select` or `multiselect` elicitation field.
public struct ElicitationOption: Codable, Hashable, Sendable, Identifiable {
	public let value: String
	public let label: String

	public var id: String { value }

	public init(value: String, label: String) {
		self.value = value
		self.label = label
	}

	public init?(json: JSONValue) {
		guard let object = json.object,
			let value = object["value"]?.string,
			let label = object["label"]?.string
		else { return nil }
		self.value = value
		self.label = label
	}
}

/// Supported string formats for `text` elicitation fields.
public enum ElicitationTextFormat: String, Codable, Hashable, Sendable {
	case email
	case uri
	case date
	case dateTime = "date-time"
}

/// One field of a `form` MCP elicitation request.
public struct ElicitationField: Codable, Hashable, Sendable, Identifiable {
	public enum Kind: Hashable, Sendable {
		case text(format: ElicitationTextFormat?, minLength: Int?, maxLength: Int?, defaultValue: String?)
		case number(minimum: Double?, maximum: Double?, defaultValue: Double?)
		case integer(minimum: Double?, maximum: Double?, defaultValue: Double?)
		case boolean(defaultValue: Bool?)
		case select(options: [ElicitationOption], defaultValue: String?)
		case multiselect(options: [ElicitationOption], minItems: Int?, maxItems: Int?, defaultValue: [String]?)
	}

	public let key: String
	public let label: String
	public let description: String?
	public let required: Bool
	public let kind: Kind

	public var id: String { key }

	public init(key: String, label: String, description: String? = nil, required: Bool, kind: Kind) {
		self.key = key
		self.label = label
		self.description = description
		self.required = required
		self.kind = kind
	}

	public init?(json: JSONValue) {
		guard let object = json.object,
			let key = object["key"]?.string,
			let label = object["label"]?.string,
			let required = object["required"]?.bool,
			let type = object["type"]?.string,
			let description = Self.optionalString(object["description"])
		else { return nil }
		self.key = key
		self.label = label
		self.description = description
		self.required = required
		switch type {
		case "text":
			guard let rawFormat = Self.optionalString(object["format"]),
				let minLength = Self.optionalInt(object["minLength"]),
				let maxLength = Self.optionalInt(object["maxLength"]),
				let defaultValue = Self.optionalString(object["default"])
			else { return nil }
			let format: ElicitationTextFormat?
			if let rawFormat {
				guard let parsed = ElicitationTextFormat(rawValue: rawFormat) else { return nil }
				format = parsed
			} else {
				format = nil
			}
			kind = .text(format: format, minLength: minLength, maxLength: maxLength, defaultValue: defaultValue)
		case "number":
			guard let minimum = Self.optionalDouble(object["minimum"]),
				let maximum = Self.optionalDouble(object["maximum"]),
				let defaultValue = Self.optionalDouble(object["default"])
			else { return nil }
			kind = .number(minimum: minimum, maximum: maximum, defaultValue: defaultValue)
		case "integer":
			guard let minimum = Self.optionalDouble(object["minimum"]),
				let maximum = Self.optionalDouble(object["maximum"]),
				let defaultValue = Self.optionalDouble(object["default"])
			else { return nil }
			kind = .integer(minimum: minimum, maximum: maximum, defaultValue: defaultValue)
		case "boolean":
			guard let defaultValue = Self.optionalBool(object["default"]) else { return nil }
			kind = .boolean(defaultValue: defaultValue)
		case "select":
			guard let options = Self.decodeOptions(object["options"]),
				let defaultValue = Self.optionalString(object["default"])
			else { return nil }
			kind = .select(options: options, defaultValue: defaultValue)
		case "multiselect":
			guard let options = Self.decodeOptions(object["options"]),
				let minItems = Self.optionalInt(object["minItems"]),
				let maxItems = Self.optionalInt(object["maxItems"]),
				let defaultValue = Self.optionalStringArray(object["default"])
			else { return nil }
			kind = .multiselect(options: options, minItems: minItems, maxItems: maxItems, defaultValue: defaultValue)
		default:
			return nil
		}
	}

	private static func optionalString(_ raw: JSONValue?) -> String?? {
		switch raw {
		case nil, .null: .some(nil)
		case .string(let value): .some(value)
		default: nil
		}
	}

	private static func optionalDouble(_ raw: JSONValue?) -> Double?? {
		switch raw {
		case nil, .null: .some(nil)
		default: raw?.number.map { .some($0) }
		}
	}

	private static func optionalInt(_ raw: JSONValue?) -> Int?? {
		switch raw {
		case nil, .null: .some(nil)
		case .number(let value):
			Int(exactly: value).map { .some($0) }
		case .largeInteger(let value):
			Int(value.description).map { .some($0) }
		default: nil
		}
	}

	private static func optionalBool(_ raw: JSONValue?) -> Bool?? {
		switch raw {
		case nil, .null: .some(nil)
		case .bool(let value): .some(value)
		default: nil
		}
	}

	private static func optionalStringArray(_ raw: JSONValue?) -> [String]?? {
		switch raw {
		case nil, .null: return .some(nil)
		case .array(let items):
			var values: [String] = []
			values.reserveCapacity(items.count)
			for item in items {
				guard let string = item.string else { return nil }
				values.append(string)
			}
			return .some(values)
		default: return nil
		}
	}

	private static func decodeOptions(_ raw: JSONValue?) -> [ElicitationOption]? {
		guard let items = raw?.array else { return nil }
		var options: [ElicitationOption] = []
		options.reserveCapacity(items.count)
		for item in items {
			guard let option = ElicitationOption(json: item) else { return nil }
			options.append(option)
		}
		return options
	}

	private enum CodingKeys: String, CodingKey {
		case key, label, description, required, type
		case format, minLength, maxLength, minimum, maximum, options, minItems, maxItems
		case defaultValue = "default"
	}

	public init(from decoder: any Decoder) throws {
		let c = try decoder.container(keyedBy: CodingKeys.self)
		key = try c.decode(String.self, forKey: .key)
		label = try c.decode(String.self, forKey: .label)
		description = try c.decodeIfPresent(String.self, forKey: .description)
		required = try c.decode(Bool.self, forKey: .required)
		let type = try c.decode(String.self, forKey: .type)
		switch type {
		case "text":
			kind = .text(
				format: try c.decodeIfPresent(ElicitationTextFormat.self, forKey: .format),
				minLength: try c.decodeIfPresent(Int.self, forKey: .minLength),
				maxLength: try c.decodeIfPresent(Int.self, forKey: .maxLength),
				defaultValue: try c.decodeIfPresent(String.self, forKey: .defaultValue)
			)
		case "number":
			kind = .number(
				minimum: try c.decodeIfPresent(Double.self, forKey: .minimum),
				maximum: try c.decodeIfPresent(Double.self, forKey: .maximum),
				defaultValue: try c.decodeIfPresent(Double.self, forKey: .defaultValue)
			)
		case "integer":
			kind = .integer(
				minimum: try c.decodeIfPresent(Double.self, forKey: .minimum),
				maximum: try c.decodeIfPresent(Double.self, forKey: .maximum),
				defaultValue: try c.decodeIfPresent(Double.self, forKey: .defaultValue)
			)
		case "boolean":
			kind = .boolean(defaultValue: try c.decodeIfPresent(Bool.self, forKey: .defaultValue))
		case "select":
			kind = .select(
				options: try c.decode([ElicitationOption].self, forKey: .options),
				defaultValue: try c.decodeIfPresent(String.self, forKey: .defaultValue)
			)
		case "multiselect":
			kind = .multiselect(
				options: try c.decode([ElicitationOption].self, forKey: .options),
				minItems: try c.decodeIfPresent(Int.self, forKey: .minItems),
				maxItems: try c.decodeIfPresent(Int.self, forKey: .maxItems),
				defaultValue: try c.decodeIfPresent([String].self, forKey: .defaultValue)
			)
		default:
			throw DecodingError.dataCorruptedError(
				forKey: .type, in: c, debugDescription: "Unsupported elicitation field type: \(type)"
			)
		}
	}

	public func encode(to encoder: any Encoder) throws {
		var c = encoder.container(keyedBy: CodingKeys.self)
		try c.encode(key, forKey: .key)
		try c.encode(label, forKey: .label)
		try c.encodeIfPresent(description, forKey: .description)
		try c.encode(required, forKey: .required)
		switch kind {
		case .text(let format, let minLength, let maxLength, let defaultValue):
			try c.encode("text", forKey: .type)
			try c.encodeIfPresent(format, forKey: .format)
			try c.encodeIfPresent(minLength, forKey: .minLength)
			try c.encodeIfPresent(maxLength, forKey: .maxLength)
			try c.encodeIfPresent(defaultValue, forKey: .defaultValue)
		case .number(let minimum, let maximum, let defaultValue):
			try c.encode("number", forKey: .type)
			try c.encodeIfPresent(minimum, forKey: .minimum)
			try c.encodeIfPresent(maximum, forKey: .maximum)
			try c.encodeIfPresent(defaultValue, forKey: .defaultValue)
		case .integer(let minimum, let maximum, let defaultValue):
			try c.encode("integer", forKey: .type)
			try c.encodeIfPresent(minimum, forKey: .minimum)
			try c.encodeIfPresent(maximum, forKey: .maximum)
			try c.encodeIfPresent(defaultValue, forKey: .defaultValue)
		case .boolean(let defaultValue):
			try c.encode("boolean", forKey: .type)
			try c.encodeIfPresent(defaultValue, forKey: .defaultValue)
		case .select(let options, let defaultValue):
			try c.encode("select", forKey: .type)
			try c.encode(options, forKey: .options)
			try c.encodeIfPresent(defaultValue, forKey: .defaultValue)
		case .multiselect(let options, let minItems, let maxItems, let defaultValue):
			try c.encode("multiselect", forKey: .type)
			try c.encode(options, forKey: .options)
			try c.encodeIfPresent(minItems, forKey: .minItems)
			try c.encodeIfPresent(maxItems, forKey: .maxItems)
			try c.encodeIfPresent(defaultValue, forKey: .defaultValue)
		}
	}
}

/// An MCP server prompt waiting for a member's answer (`elicitation/create`).
public struct ElicitationPrompt: Codable, Hashable, Sendable, Identifiable {
	/// WebSocket frame type carrying the full pending prompt list.
	public static let frameType = "hare_elicitations"
	/// WebSocket query parameter advertising that this client renders MCP elicitations.
	public static let clientQueryParam = "hare_elicitation"

	public enum Mode: Hashable, Sendable {
		case form(message: String, fields: [ElicitationField])
		case url(message: String, url: String)
	}

	public let id: String
	public let server: String
	public let expiresAt: Double
	public let mode: Mode

	public var message: String {
		switch mode {
		case .form(let message, _), .url(let message, _): message
		}
	}

	/// Validated `https:` URL when `mode` is `.url`, else `nil` (rejects non-HTTPS schemes).
	public var httpsURL: URL? {
		guard case .url(_, let raw) = mode,
			let parsed = URL(string: raw),
			parsed.scheme?.lowercased() == "https",
			parsed.host != nil
		else { return nil }
		return parsed
	}

	public init(id: String, server: String, expiresAt: Double, mode: Mode) {
		self.id = id
		self.server = server
		self.expiresAt = expiresAt
		self.mode = mode
	}

	private enum CodingKeys: String, CodingKey {
		case id, server, expiresAt, mode, message, fields, url
	}

	public init(from decoder: any Decoder) throws {
		let c = try decoder.container(keyedBy: CodingKeys.self)
		id = try c.decode(String.self, forKey: .id)
		server = try c.decode(String.self, forKey: .server)
		expiresAt = try c.decode(Double.self, forKey: .expiresAt)
		let modeName = try c.decode(String.self, forKey: .mode)
		let message = try c.decode(String.self, forKey: .message)
		switch modeName {
		case "form":
			let fields = try c.decode([ElicitationField].self, forKey: .fields)
			mode = .form(message: message, fields: fields)
		case "url":
			let url = try c.decode(String.self, forKey: .url)
			mode = .url(message: message, url: url)
		default:
			throw DecodingError.dataCorruptedError(
				forKey: .mode, in: c, debugDescription: "Unsupported elicitation mode: \(modeName)"
			)
		}
	}

	public func encode(to encoder: any Encoder) throws {
		var c = encoder.container(keyedBy: CodingKeys.self)
		try c.encode(id, forKey: .id)
		try c.encode(server, forKey: .server)
		try c.encode(expiresAt, forKey: .expiresAt)
		switch mode {
		case .form(let message, let fields):
			try c.encode("form", forKey: .mode)
			try c.encode(message, forKey: .message)
			try c.encode(fields, forKey: .fields)
		case .url(let message, let url):
			try c.encode("url", forKey: .mode)
			try c.encode(message, forKey: .message)
			try c.encode(url, forKey: .url)
		}
	}

	public init?(json: JSONValue) {
		guard let object = json.object,
			let id = object["id"]?.string,
			let server = object["server"]?.string,
			let expiresAt = object["expiresAt"]?.number,
			let modeName = object["mode"]?.string,
			let message = object["message"]?.string
		else { return nil }
		self.id = id
		self.server = server
		self.expiresAt = expiresAt
		switch modeName {
		case "form":
			guard let rawFields = object["fields"]?.array else { return nil }
			var fields: [ElicitationField] = []
			fields.reserveCapacity(rawFields.count)
			for rawField in rawFields {
				guard let field = ElicitationField(json: rawField) else { return nil }
				fields.append(field)
			}
			mode = .form(message: message, fields: fields)
		case "url":
			guard let url = object["url"]?.string else { return nil }
			mode = .url(message: message, url: url)
		default:
			return nil
		}
	}

	/// Decodes a `hare_elicitations` WebSocket frame into its pending prompt list, or `nil` for other frames.
	public static func parseFrame(_ frame: JSONValue) -> [ElicitationPrompt]? {
		guard frame["type"]?.string == frameType, let pending = frame["pending"]?.array else { return nil }
		return pending.compactMap(ElicitationPrompt.init(json:))
	}
}

/// Mutable form draft value for one elicitation field.
public enum ElicitationDraftValue: Hashable, Sendable {
	case text(String)
	case bool(Bool)
	case selected([String])
}

/// Pure form-draft helpers mirroring `apps/web/src/components/elicitation-prompts.tsx`.
public enum ElicitationDraft {
	/// Builds the initial draft from field defaults.
	public static func initial(for fields: [ElicitationField]) -> [String: ElicitationDraftValue] {
		var draft: [String: ElicitationDraftValue] = [:]
		draft.reserveCapacity(fields.count)
		for field in fields {
			switch field.kind {
			case .text(_, _, _, let defaultValue):
				if let defaultValue { draft[field.key] = .text(defaultValue) }
			case .number(_, _, let defaultValue):
				if let defaultValue { draft[field.key] = .text(formatNumber(defaultValue)) }
			case .integer(_, _, let defaultValue):
				if let defaultValue { draft[field.key] = .text(formatNumber(defaultValue)) }
			case .boolean(let defaultValue):
				if let defaultValue { draft[field.key] = .bool(defaultValue) }
			case .select(_, let defaultValue):
				if let defaultValue { draft[field.key] = .text(defaultValue) }
			case .multiselect(_, _, _, let defaultValue):
				if let defaultValue { draft[field.key] = .selected(defaultValue) }
			}
		}
		return draft
	}

	/// Validates a draft against field constraints before sending; `nil` when valid.
	public static func validationError(
		fields: [ElicitationField], draft: [String: ElicitationDraftValue]
	) -> String? {
		for field in fields {
			let value = draft[field.key]
			switch field.kind {
			case .boolean:
				continue
			case .multiselect(_, let minItems, let maxItems, _):
				let chosen: [String] = if case .selected(let list) = value { list } else { [] }
				if !chosen.isEmpty || field.required {
					if let minItems, chosen.count < minItems {
						return "\(field.label): choose at least \(minItems)."
					}
					if let maxItems, chosen.count > maxItems {
						return "\(field.label): choose at most \(maxItems)."
					}
				}
			case .select(let options, _):
				let text: String = if case .text(let s) = value { s } else { "" }
				if text.isEmpty {
					if field.required { return "\(field.label) is required." }
				} else if !options.contains(where: { $0.value == text }) {
					return "\(field.label): choose one of the listed options."
				}
			case .number(let minimum, let maximum, _):
				let text: String = if case .text(let s) = value { s.trimmingCharacters(in: .whitespacesAndNewlines) } else { "" }
				if text.isEmpty {
					if field.required { return "\(field.label) is required." }
				} else if let num = Double(text), num.isFinite {
					if let minimum, num < minimum { return "\(field.label): must be at least \(formatNumber(minimum))." }
					if let maximum, num > maximum { return "\(field.label): must be at most \(formatNumber(maximum))." }
				} else {
					return "\(field.label): enter a valid number."
				}
			case .integer(let minimum, let maximum, _):
				let text: String = if case .text(let s) = value { s.trimmingCharacters(in: .whitespacesAndNewlines) } else { "" }
				if text.isEmpty {
					if field.required { return "\(field.label) is required." }
				} else if let intVal = Int(text) {
					let num = Double(intVal)
					if let minimum, num < minimum { return "\(field.label): must be at least \(formatNumber(minimum))." }
					if let maximum, num > maximum { return "\(field.label): must be at most \(formatNumber(maximum))." }
				} else {
					return "\(field.label): enter a whole number."
				}
			case .text(_, let minLength, let maxLength, _):
				let text: String = if case .text(let s) = value { s } else { "" }
				if text.isEmpty {
					if field.required { return "\(field.label) is required." }
				} else {
					if let minLength, text.count < minLength {
						return "\(field.label): must be at least \(minLength) characters."
					}
					if let maxLength, text.count > maxLength {
						return "\(field.label): must be at most \(maxLength) characters."
					}
				}
			}
		}
		return nil
	}

	/// Converts the draft into the `content` map sent to `answerElicitation`.
	/// Untouched or emptied optional inputs are omitted so the server validates them as absent.
	public static func content(
		fields: [ElicitationField], draft: [String: ElicitationDraftValue]
	) -> [String: JSONValue] {
		var result: [String: JSONValue] = [:]
		result.reserveCapacity(fields.count)
		for field in fields {
			let value = draft[field.key]
			switch field.kind {
			case .boolean:
				if case .bool(let flag) = value {
					result[field.key] = .bool(flag)
				} else if field.required {
					result[field.key] = .bool(false)
				}
			case .multiselect:
				let chosen: [String] = if case .selected(let list) = value { list } else { [] }
				if !chosen.isEmpty || field.required {
					result[field.key] = .array(chosen.map { .string($0) })
				}
			case .number:
				if case .text(let s) = value {
					let trimmed = s.trimmingCharacters(in: .whitespacesAndNewlines)
					if !trimmed.isEmpty, let num = Double(trimmed), num.isFinite {
						// Reading it as JSON keeps the digits of a whole number too long for `Int`.
						let long = trimmed.allSatisfy(\.isNumber) ? JSONValue.parse(trimmed) : nil
						result[field.key] = Int(trimmed).map(JSONValue.init(wholeNumber:)) ?? long ?? .number(num)
					}
				}
			case .integer:
				if case .text(let s) = value {
					let trimmed = s.trimmingCharacters(in: .whitespacesAndNewlines)
					if !trimmed.isEmpty, let intVal = Int(trimmed) {
						result[field.key] = JSONValue(wholeNumber: intVal)
					}
				}
			case .select:
				if case .text(let s) = value, !s.isEmpty {
					result[field.key] = .string(s)
				}
			case .text:
				if case .text(let s) = value, !s.isEmpty {
					result[field.key] = .string(s)
				}
			}
		}
		return result
	}

	/// Formats the `answer` RPC payload for `answerElicitation(id, answer)`.
	public static func answerPayload(action: ElicitationAction, content: [String: JSONValue]? = nil) -> JSONValue {
		var payload: [String: JSONValue] = ["action": .string(action.rawValue)]
		if let content {
			payload["content"] = .object(content)
		}
		return .object(payload)
	}

	private static func formatNumber(_ value: Double) -> String {
		Int(exactly: value).map(String.init) ?? String(value)
	}
}
