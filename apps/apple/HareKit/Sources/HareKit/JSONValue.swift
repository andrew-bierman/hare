#if canImport(CoreFoundation)
import CoreFoundation
#endif
import Foundation
import Synchronization

/// Any JSON value. Chat frames, message parts and tool payloads are open-ended, so they are kept as JSON
/// and read through typed views (`UIPart`) instead of being decoded into fixed types that drop what they
/// don't know. An absent key and `nil` mean the same thing (JavaScript's `undefined`); `.null` is JSON null.
public enum JSONValue: Hashable, Sendable, Codable {
	case null
	case bool(Bool)
	case number(Double)
	/// A whole number a `Double` would round, such as a 64-bit ID.
	case largeInteger(Decimal)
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
			self = value.magnitude >= Self.exactIntegerLimit
				? Self.exactNumber(value, decimal: try? container.decode(Decimal.self)) : .number(value)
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
		case .largeInteger(let value): try container.encode(value)
		case .string(let value): try container.encode(value)
		case .array(let value): try container.encode(value)
		case .object(let value): try container.encode(value)
		}
	}

	/// From 2^53 up, neighbouring whole numbers can share one `Double`.
	private static let exactIntegerLimit = 9_007_199_254_740_992.0

	/// `largeInteger` when `value` would print as a different number.
	private static func exactNumber(_ value: Double, decimal: Decimal?) -> JSONValue {
		guard value.magnitude >= exactIntegerLimit, let decimal, decimal.isFinite, decimal.exponent >= 0,
			Decimal(string: "\(value)") != decimal
		else { return .number(value) }
		return .largeInteger(decimal)
	}

	private static func exactNumber(_ number: NSNumber) -> JSONValue {
		// A number written with an exponent arrives as a `Double`; turning that into a `Decimal` makes up digits.
		let isDouble = !(number is NSDecimalNumber) && ["d", "f"].contains(String(cString: number.objCType))
		return exactNumber(number.doubleValue, decimal: isDouble ? nil : number.decimalValue)
	}

	/// A whole number with every digit kept.
	public init(wholeNumber value: Int) {
		self = Self.exactNumber(Double(value), decimal: Decimal(value))
	}

	private static func makeEncoder(pretty: Bool) -> JSONEncoder {
		let encoder = JSONEncoder()
		encoder.outputFormatting = pretty ? [.sortedKeys, .prettyPrinted, .withoutEscapingSlashes] : [.sortedKeys, .withoutEscapingSlashes]
		return encoder
	}

	private static let compactEncoder = Mutex(makeEncoder(pretty: false))
	private static let prettyEncoder = Mutex(makeEncoder(pretty: true))

	/// Parses JSON text; nil when it isn't JSON.
	public static func parse(_ text: String) -> JSONValue? {
		let data = Data(text.utf8)
		guard let raw = try? JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed) else {
			return nil
		}
		return JSONValue(jsonObject: raw)
	}

	private init?(jsonObject raw: Any) {
		if raw is NSNull {
			self = .null
		} else if let string = raw as? String {
			self = .string(string)
		} else if let number = raw as? NSNumber {
			#if canImport(CoreFoundation)
				if CFGetTypeID(number) == CFBooleanGetTypeID() {
					self = .bool(number.boolValue)
				} else {
					self = Self.exactNumber(number)
				}
			#else
				if type(of: number) == type(of: NSNumber(value: true)) {
					self = .bool(number.boolValue)
				} else {
					self = Self.exactNumber(number)
				}
			#endif
		} else if let array = raw as? [Any] {
			var result: [JSONValue] = []
			result.reserveCapacity(array.count)
			for item in array {
				guard let converted = JSONValue(jsonObject: item) else { return nil }
				result.append(converted)
			}
			self = .array(result)
		} else if let dict = raw as? [String: Any] {
			var result: [String: JSONValue] = Dictionary(minimumCapacity: dict.count)
			for (key, value) in dict {
				guard let converted = JSONValue(jsonObject: value) else { return nil }
				result[key] = converted
			}
			self = .object(result)
		} else {
			return nil
		}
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
		let data: Data? = if pretty {
			Self.prettyEncoder.withLock { try? $0.encode(self) }
		} else {
			Self.compactEncoder.withLock { try? $0.encode(self) }
		}
		return data.map { String(decoding: $0, as: UTF8.self) } ?? "null"
	}

	/// The value under `key` of an object; setting nil removes the key.
	public subscript(key: String) -> JSONValue? {
		get {
			if case .object(let object) = self { return object[key] }
			return nil
		}
		set {
			guard case .object(var object) = self else { return }
			self = .null
			object[key] = newValue
			self = .object(object)
		}
	}

	/// Appends `delta` in place to the string value stored under `key` (or initializes it if absent),
	/// avoiding copy-on-write dictionary and string reallocations during token streaming.
	public mutating func appendString(_ delta: String, forKey key: String) {
		guard !delta.isEmpty, case .object(var object) = self else { return }
		self = .null
		if case .string(var existing) = object.removeValue(forKey: key) {
			existing.append(delta)
			object[key] = .string(existing)
		} else {
			object[key] = .string(delta)
		}
		self = .object(object)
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
		switch self {
		case .number(let value): value
		case .largeInteger(let value): NSDecimalNumber(decimal: value).doubleValue
		default: nil
		}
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
