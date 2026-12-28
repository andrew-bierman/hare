import Foundation

/// Any JSON value. Chat frames, message parts and tool payloads are open-ended, so they are kept as JSON
/// and read through typed views (`UIPart`) instead of being decoded into fixed types that drop what they
/// don't know. An absent key and `nil` mean the same thing (JavaScript's `undefined`); `.null` is JSON null.
public enum JSONValue: Hashable, Sendable, Codable {
	case null
	case bool(Bool)
	case number(Double)
	case string(String)
	case array([JSONValue])
	case object([String: JSONValue])

	public init(from decoder: any Decoder) throws {
		let container = try decoder.singleValueContainer()
		if container.decodeNil() {
			self = .null
		} else if let value = try? container.decode(Bool.self) {
			self = .bool(value)
		} else if let value = try? container.decode(Double.self) {
			self = .number(value)
		} else if let value = try? container.decode(String.self) {
			self = .string(value)
		} else if let value = try? container.decode([JSONValue].self) {
			self = .array(value)
		} else {
			self = .object(try container.decode([String: JSONValue].self))
		}
	}

	public func encode(to encoder: any Encoder) throws {
		var container = encoder.singleValueContainer()
		switch self {
		case .null: try container.encodeNil()
		case .bool(let value): try container.encode(value)
		case .number(let value): try container.encode(value)
		case .string(let value): try container.encode(value)
		case .array(let value): try container.encode(value)
		case .object(let value): try container.encode(value)
		}
	}

	/// Parses JSON text; nil when it isn't JSON.
	public static func parse(_ text: String) -> JSONValue? {
		guard let data = text.data(using: .utf8) else { return nil }
		return try? JSONDecoder().decode(JSONValue.self, from: data)
	}

	/// Compact JSON text, keys sorted.
	public var jsonString: String {
		encoded(pretty: false)
	}

	/// Indented JSON text, keys sorted, for showing raw content.
	public var prettyString: String {
		encoded(pretty: true)
	}

	private func encoded(pretty: Bool) -> String {
		let encoder = JSONEncoder()
		encoder.outputFormatting = pretty ? [.sortedKeys, .prettyPrinted, .withoutEscapingSlashes] : [.sortedKeys, .withoutEscapingSlashes]
		return (try? encoder.encode(self)).flatMap { String(data: $0, encoding: .utf8) } ?? "null"
	}

	/// The value under `key` of an object; setting nil removes the key.
	public subscript(key: String) -> JSONValue? {
		get {
			if case .object(let object) = self { return object[key] }
			return nil
		}
		set {
			guard case .object(var object) = self else { return }
			object[key] = newValue
			self = .object(object)
		}
	}

	public var string: String? {
		if case .string(let value) = self { return value }
		return nil
	}

	public var bool: Bool? {
		if case .bool(let value) = self { return value }
		return nil
	}

	public var number: Double? {
		if case .number(let value) = self { return value }
		return nil
	}

	public var array: [JSONValue]? {
		if case .array(let value) = self { return value }
		return nil
	}

	public var object: [String: JSONValue]? {
		if case .object(let value) = self { return value }
		return nil
	}

	/// Objects merged key by key, recursively; other values are replaced (the AI SDK's `mergeObjects`).
	public func merging(_ other: JSONValue) -> JSONValue {
		guard case .object(var base) = self, case .object(let overlay) = other else { return other }
		for (key, value) in overlay {
			base[key] = base[key].map { $0.merging(value) } ?? value
		}
		return .object(base)
	}
}

extension JSONValue: ExpressibleByStringLiteral, ExpressibleByBooleanLiteral, ExpressibleByDictionaryLiteral,
	ExpressibleByArrayLiteral, ExpressibleByFloatLiteral, ExpressibleByIntegerLiteral, ExpressibleByNilLiteral
{
	public init(stringLiteral value: String) { self = .string(value) }
	public init(booleanLiteral value: Bool) { self = .bool(value) }
	public init(dictionaryLiteral elements: (String, JSONValue)...) {
		self = .object(Dictionary(elements, uniquingKeysWith: { $1 }))
	}
	public init(arrayLiteral elements: JSONValue...) { self = .array(elements) }
	public init(floatLiteral value: Double) { self = .number(value) }
	public init(integerLiteral value: Int) { self = .number(Double(value)) }
	public init(nilLiteral: ()) { self = .null }
}
