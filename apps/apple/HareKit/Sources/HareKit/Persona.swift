import Foundation

/// The four body shapes an agent can wear, in the web's order so auto-picks agree.
public enum PersonaShape: String, CaseIterable, Hashable, Sendable, Codable {
	case orb
	case pebble
	case ghost
	case bot

	public var label: String {
		switch self {
		case .orb: "Orb"
		case .pebble: "Pebble"
		case .ghost: "Ghost"
		case .bot: "Bot"
		}
	}
}

/// The six colours an agent can wear, in the web's order so auto-picks agree.
public enum PersonaColor: String, CaseIterable, Hashable, Sendable, Codable {
	case graphite
	case indigo
	case teal
	case green
	case amber
	case rose

	public var label: String {
		switch self {
		case .graphite: "Graphite"
		case .indigo: "Indigo"
		case .teal: "Teal"
		case .green: "Green"
		case .amber: "Amber"
		case .rose: "Rose"
		}
	}
}

/// How the face reads and how it moves, in the web's order so auto-picks agree.
public enum PersonaTemperament: String, CaseIterable, Hashable, Sendable, Codable {
	case calm
	case cheerful
	case focused

	/// The web's full label, including what it looks like: "Calm: round eyes, slow movement".
	public var label: String {
		switch self {
		case .calm: "Calm: round eyes, slow movement"
		case .cheerful: "Cheerful: wide eyes, a bit of bounce"
		case .focused: "Focused: narrow eyes, very still"
		}
	}

	/// The word before the colon, for swatch buttons.
	public var shortLabel: String {
		switch self {
		case .calm: "Calm"
		case .cheerful: "Cheerful"
		case .focused: "Focused"
		}
	}
}

/// What the agent is doing, as one value, so every place that shows its persona agrees.
public enum PersonaState: String, CaseIterable, Hashable, Sendable, Codable {
	case idle
	case listening
	case thinking
	case tool
	case speaking
	case approval
	case error
	case asleep

	public var label: String {
		switch self {
		case .idle: "Ready"
		case .listening: "Listening"
		case .thinking: "Thinking"
		case .tool: "Using a tool"
		case .speaking: "Speaking"
		case .approval: "Needs approval"
		case .error: "Something went wrong"
		case .asleep: "Resting"
		}
	}
}

/// The look actually shown: a shape, a colour and a temperament, all resolved.
public struct PersonaLook: Hashable, Sendable, Codable {
	public let shape: PersonaShape
	public let color: PersonaColor
	public let temperament: PersonaTemperament

	public init(shape: PersonaShape, color: PersonaColor, temperament: PersonaTemperament) {
		self.shape = shape
		self.color = color
		self.temperament = temperament
	}
}

/// A saved choice. Each axis is optional: nil means "automatic", picked from the agent id.
public struct PersonaChoice: Hashable, Sendable, Codable {
	public var shape: PersonaShape?
	public var color: PersonaColor?
	public var temperament: PersonaTemperament?

	public init(shape: PersonaShape? = nil, color: PersonaColor? = nil, temperament: PersonaTemperament? = nil) {
		self.shape = shape
		self.color = color
		self.temperament = temperament
	}

	/// Every axis automatic.
	public static let automatic = PersonaChoice()

	public var isAutomatic: Bool { shape == nil && color == nil && temperament == nil }

	/// The look this choice resolves to for an agent.
	public func look(for agentID: String) -> PersonaLook {
		Self.resolve(choice: self, agentID: agentID)
	}

	public init(from decoder: any Decoder) throws {
		let container = try decoder.container(keyedBy: CodingKeys.self)
		shape = Self.decode(container, key: .shape) { PersonaShape(rawValue: $0) }
		color = Self.decode(container, key: .color) { PersonaColor(rawValue: $0) }
		temperament = Self.decode(container, key: .temperament) { PersonaTemperament(rawValue: $0) }
	}

	public func encode(to encoder: any Encoder) throws {
		var container = encoder.container(keyedBy: CodingKeys.self)
		try container.encode(shape?.rawValue ?? "auto", forKey: .shape)
		try container.encode(color?.rawValue ?? "auto", forKey: .color)
		try container.encode(temperament?.rawValue ?? "auto", forKey: .temperament)
	}

	private enum CodingKeys: String, CodingKey {
		case shape, color, temperament
	}

	private static func decode<Value: RawRepresentable>(
		_ container: KeyedDecodingContainer<CodingKeys>,
		key: CodingKeys,
		rawValue: (String) -> Value?
	) -> Value? where Value.RawValue == String {
		guard let string = try? container.decodeIfPresent(String.self, forKey: key), string != "auto" else {
			return nil
		}
		return rawValue(string)
	}

	/// The choice stored in a loaded definition's `persona` object, or nil when it has none.
	/// Unknown or "auto" values read as automatic, so a newer server's look never breaks the picker.
	public static func fromDefinition(_ definition: JSONValue) -> PersonaChoice? {
		guard let persona = definition["persona"]?.object else { return nil }
		func axis<Value: RawRepresentable>(_ key: String, _ rawValue: (String) -> Value?) -> Value?
		where Value.RawValue == String {
			guard let string = persona[key]?.string, string != "auto" else { return nil }
			return rawValue(string)
		}
		return PersonaChoice(
			shape: axis("shape") { PersonaShape(rawValue: $0) },
			color: axis("color") { PersonaColor(rawValue: $0) },
			temperament: axis("temperament") { PersonaTemperament(rawValue: $0) }
		)
	}

	/// The choice as a definition `persona` object: every axis present, "auto" where unset.
	public func jsonValue() -> JSONValue {
		.object([
			"shape": .string(shape?.rawValue ?? "auto"),
			"color": .string(color?.rawValue ?? "auto"),
			"temperament": .string(temperament?.rawValue ?? "auto"),
		])
	}
}

extension PersonaChoice {
	/// The look actually shown: the saved choice, with each automatic axis picked from the agent id.
	/// The hash is FNV-1a over UTF-16 code units, exactly as the web picks, so both clients agree.
	public static func resolve(choice: PersonaChoice?, agentID: String) -> PersonaLook {
		func pick<T>(_ options: [T], salt: String) -> T {
			options[Int(hash("\(salt):\(agentID)") % UInt32(options.count))]
		}
		return PersonaLook(
			shape: choice?.shape ?? pick(PersonaShape.allCases, salt: "shape"),
			color: choice?.color ?? pick(PersonaColor.allCases, salt: "color"),
			temperament: choice?.temperament ?? pick(PersonaTemperament.allCases, salt: "temperament")
		)
	}

	/// The fully automatic look for an agent.
	public static func resolve(agentID: String) -> PersonaLook {
		resolve(choice: nil, agentID: agentID)
	}

	private static func hash(_ text: String) -> UInt32 {
		var value: UInt32 = 0x811c9dc5
		for unit in text.utf16 {
			value = (value ^ UInt32(unit)) &* 0x01000193
		}
		return value
	}
}

/// Where a customised look is kept, per agent id.
public protocol PersonaChoiceStore {
	func choice(for agentID: String) -> PersonaChoice?
	func setChoice(_ choice: PersonaChoice?, for agentID: String)
}

/// Device-only storage in `UserDefaults`, for agents whose definition has no `persona` yet.
public final class UserDefaultsPersonaChoiceStore: PersonaChoiceStore {
	private let defaults: UserDefaults

	public init(defaults: UserDefaults = .standard) {
		self.defaults = defaults
	}

	public func choice(for agentID: String) -> PersonaChoice? {
		guard let data = defaults.data(forKey: Self.key(for: agentID)) else { return nil }
		return try? JSONDecoder().decode(PersonaChoice.self, from: data)
	}

	public func setChoice(_ choice: PersonaChoice?, for agentID: String) {
		let key = Self.key(for: agentID)
		guard let choice, !choice.isAutomatic else {
			defaults.removeObject(forKey: key)
			return
		}
		if let data = try? JSONEncoder().encode(choice) {
			defaults.set(data, forKey: key)
		}
	}

	private static func key(for agentID: String) -> String {
		"persona.choice.\(agentID)"
	}
}
