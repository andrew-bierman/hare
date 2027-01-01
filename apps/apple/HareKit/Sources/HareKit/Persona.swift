import Foundation

/// The colour that stands for an agent in chat and calls: `persona.color` in its definition, shared
/// with the web. Mirrors `packages/definition/src/persona.ts`, in the same order so automatic picks agree.
public enum PersonaColor: String, CaseIterable, Hashable, Sendable {
	case graphite
	case indigo
	case teal
	case green
	case amber
	case rose

	/// One mid tone each, so the same value reads on light and dark backgrounds, as 0xRRGGBB.
	public var rgb: UInt32 {
		switch self {
		case .graphite: 0x8a8a99
		case .indigo: 0x6366f1
		case .teal: 0x14b8a6
		case .green: 0x22c55e
		case .amber: 0xf59e0b
		case .rose: 0xf43f5e
		}
	}

	/// The activity orb's ink, as the web draws it: far dots fade out, so deeper than `rgb`.
	public func inkRGB(dark: Bool) -> UInt32 {
		switch self {
		case .graphite: dark ? 0xf4f4f5 : 0x27272a
		case .indigo: dark ? 0xc7d2fe : 0x3730a3
		case .teal: dark ? 0x99f6e4 : 0x115e59
		case .green: dark ? 0xbbf7d0 : 0x166534
		case .amber: dark ? 0xfde68a : 0x92400e
		case .rose: dark ? 0xfecdd3 : 0x9f1239
		}
	}

	/// The colour a definition asks for. Missing, `auto` and unknown values are automatic.
	public static func resolve(definition: JSONValue?, agentID: String) -> PersonaColor {
		definition?["persona"]?["color"]?.string.flatMap(PersonaColor.init(rawValue:)) ?? automatic(agentID: agentID)
	}

	/// Picked from the agent id, as the web picks it. Graphite reads as grey, so only a definition that
	/// names it gets it.
	public static func automatic(agentID: String) -> PersonaColor {
		let hues = allCases.filter { $0 != .graphite }
		return hues[Int(personaHash("color:\(agentID)") % UInt32(hues.count))]
	}
}

/// The mascot an agent wears instead of the orb: the `persona` fields of its definition while
/// `persona.style` is `mascot`. The shape and state names are Moodbots' own ids.
public struct PersonaMascot: Hashable, Sendable {
	/// What `auto` picks from, in the web's order so both pick alike.
	public static let automaticShapes = ["robot", "cat", "fox", "owl", "ghost", "bunny", "octopus", "frog"]

	public var shape: String
	/// `flat`, or one of the shaded finishes.
	public var finish = "flat"
	/// `persona`, `own` or a hex colour.
	public var color = "persona"
	/// `default` or a hex colour.
	public var eyeColor = "default"
	public var mood = "neutral"
	public var depth = 6
	/// The Moodbots state shown while the agent is ready.
	public var expression = "idle"

	public init(shape: String) { self.shape = shape }

	/// The mascot a definition asks for, or nil for the orb. A missing shape is automatic.
	public static func resolve(definition: JSONValue?, agentID: String) -> PersonaMascot? {
		let persona = definition?["persona"]
		guard persona?["style"]?.string == "mascot" else { return nil }
		let named = persona?["mascot"]?.string
		var mascot = PersonaMascot(
			shape: named.flatMap { $0 == "auto" ? nil : $0 } ?? automaticShape(agentID: agentID))
		mascot.finish = persona?["finish"]?.string ?? mascot.finish
		mascot.color = persona?["mascotColor"]?.string ?? mascot.color
		mascot.eyeColor = persona?["eyeColor"]?.string ?? mascot.eyeColor
		mascot.mood = persona?["mood"]?.string ?? mascot.mood
		mascot.depth = persona?["depth"]?.number.map { Int($0) } ?? mascot.depth
		mascot.expression = persona?["expression"]?.string ?? mascot.expression
		return mascot
	}

	/// Picked from the agent id, as the web picks it.
	public static func automaticShape(agentID: String) -> String {
		automaticShapes[Int(personaHash("mascot:\(agentID)") % UInt32(automaticShapes.count))]
	}
}

/// FNV-1a over UTF-16 code units, as the web hashes it.
private func personaHash(_ text: String) -> UInt32 {
	var hash: UInt32 = 0x811c9dc5
	for unit in text.utf16 {
		hash = (hash ^ UInt32(unit)) &* 0x01000193
	}
	return hash
}

/// What the agent is doing, as one value, so every place that shows it agrees.
public enum PersonaState: Hashable, Sendable {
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
