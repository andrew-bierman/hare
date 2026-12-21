import Foundation

/// The agent definition's JSON Schema (`agent-definition.v1.input.schema.json`, draft 2020-12, as zod emits it),
/// read to decide how each settings field is edited and within which bounds. A node this reader doesn't
/// know becomes a read-only row, never a guess.
public struct DefinitionSchema: Sendable {
	public let root: JSONValue

	public init(_ root: JSONValue) {
		self.root = root
	}

	public init(data: Data) throws {
		root = try JSONDecoder().decode(JSONValue.self, from: data)
	}

	/// The node at a property path, e.g. `["model", "id"]`.
	public func node(at path: [String]) -> JSONValue? {
		var node = root
		for key in path {
			guard let next = node["properties"]?[key] else { return nil }
			node = next
		}
		return node
	}

	/// How a node is edited, from its type, bounds, enum and pattern.
	public static func control(for node: JSONValue) -> SchemaControl {
		let types = types(node)
		if types == ["boolean"] { return .toggle }
		if types.count == 1, types[0] == "integer" || types[0] == "number", let bounds = NumberBounds(node) {
			return .number(bounds)
		}
		if let branches = node["anyOf"]?.array, let bounds = NumberBounds(anyOf: branches) { return .number(bounds) }
		if types == ["string"] {
			if node["const"] != nil { return .unsupported }
			if let values = node["enum"]?.array?.compactMap(\.string), !values.isEmpty { return .choice(values) }
			return .text(TextRules(node))
		}
		if types == ["array"], let item = node["items"], Self.types(item) == ["object"],
			let properties = item["properties"]?.object, !properties.isEmpty,
			properties.values.allSatisfy({ Self.types($0) == ["string"] })
		{
			let keys = (item["required"]?.array?.compactMap(\.string) ?? []) + properties.keys.sorted()
			var seen = Set<String>()
			return .list(ListRules(
				keys: keys.filter { seen.insert($0).inserted },
				items: properties.mapValues(TextRules.init),
				maxItems: node["maxItems"]?.number.map(Int.init)
			))
		}
		return .unsupported
	}

	static func types(_ node: JSONValue) -> [String] {
		if let one = node["type"]?.string { return [one] }
		return node["type"]?.array?.compactMap(\.string) ?? []
	}
}

/// The editors a schema node maps to.
public enum SchemaControl: Equatable, Sendable {
	case toggle
	case number(NumberBounds)
	case choice([String])
	case text(TextRules)
	/// An array of objects with string properties (MCP servers).
	case list(ListRules)
	/// A node kind the form doesn't edit: shown read-only.
	case unsupported
}

public struct NumberBounds: Equatable, Sendable {
	public let integer: Bool
	public let minimum: Double
	public let maximum: Double
	/// Values allowed outside the range, e.g. 0 for "off".
	public let extra: [Double]

	init?(_ node: JSONValue, extra: [Double] = []) {
		guard let minimum = node["minimum"]?.number, let maximum = node["maximum"]?.number else { return nil }
		integer = DefinitionSchema.types(node).contains("integer")
		self.minimum = minimum
		self.maximum = maximum
		self.extra = extra
	}

	/// `anyOf` of number constants and one bounded number range.
	init?(anyOf branches: [JSONValue]) {
		let constants = branches.compactMap { $0["const"]?.number }
		let ranges = branches.filter { $0["const"] == nil }
		guard constants.count + ranges.count == branches.count, ranges.count == 1,
			let range = NumberBounds(ranges[0], extra: constants)
		else { return nil }
		self = range
	}

	/// The stepper range: the schema range widened to the extra values.
	public var stepperRange: ClosedRange<Double> {
		(extra + [minimum]).min()!...(extra + [maximum]).max()!
	}

	public func problem(_ value: Double) -> String? {
		if extra.contains(value) || (minimum...maximum).contains(value) && (!integer || value.rounded() == value) {
			return nil
		}
		let allowed = extra.map { Self.text($0) } + ["\(Self.text(minimum))–\(Self.text(maximum))"]
		return "Must be \(integer ? "a whole number, " : "")\(allowed.joined(separator: " or "))."
	}

	static func text(_ value: Double) -> String {
		value.rounded() == value ? String(Int(value)) : String(value)
	}
}

public struct TextRules: Equatable, Sendable {
	public let minLength: Int?
	public let maxLength: Int?
	public let pattern: String?
	public let isURI: Bool

	init(_ node: JSONValue) {
		minLength = node["minLength"]?.number.map(Int.init)
		maxLength = node["maxLength"]?.number.map(Int.init)
		pattern = node["pattern"]?.string
		isURI = node["format"]?.string == "uri"
	}

	public func problem(_ value: String) -> String? {
		if let minLength, value.count < minLength { return minLength == 1 ? "Required." : "At least \(minLength) characters." }
		if let maxLength, value.count > maxLength { return "At most \(maxLength) characters." }
		if let pattern, value.range(of: pattern, options: .regularExpression) == nil { return "Not a valid value." }
		if isURI, URL(string: value)?.scheme == nil { return "Not a URL." }
		return nil
	}
}

public struct ListRules: Equatable, Sendable {
	/// Item properties, required first.
	public let keys: [String]
	public let items: [String: TextRules]
	public let maxItems: Int?
}

extension JSONValue {
	/// The value at a property path; nil when any step is missing.
	public func value(at path: [String]) -> JSONValue? {
		path.reduce(self as JSONValue?) { node, key in node?[key] }
	}

	/// Sets the value at a property path, creating objects on the way.
	public mutating func set(_ value: JSONValue, at path: [String]) {
		guard let key = path.first else {
			self = value
			return
		}
		var child = self[key] ?? [:]
		child.set(value, at: Array(path.dropFirst()))
		self[key] = child
	}
}
