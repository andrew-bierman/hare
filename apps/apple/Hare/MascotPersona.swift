import HareKit
import Moodbots
import SwiftUI

/// The other avatar: a Moodbots mascot (MIT, see THIRD_PARTY_NOTICES.md). Flat is the library's own Swift
/// view; its other finishes exist only for the web, so `NativeMascot` shades them with Metal.
struct MascotPersona: View {
	let mascot: PersonaMascot
	let color: PersonaColor
	let state: PersonaState
	let isStill: Bool

	var body: some View {
		Group {
			if mascot.finish == "flat" {
				flat
			} else {
				NativeMascot(
					options: MascotEngineOptions(
						shape: mascot.shape, color: bodyColor, eyeColor: mascot.eyeColor, state: stateName,
						mood: mascot.mood, depth: mascot.depth, still: isStill),
					finish: mascot.finish)
			}
		}
		.allowsHitTesting(false)
	}

	private var flat: some View {
		var options = AvatarOptions(AvatarShape(stringLiteral: mascot.shape))
		options.state = AvatarState(rawValue: stateName) ?? .idle
		options.mood = AvatarMood(rawValue: mascot.mood) ?? .neutral
		options.color = mascot.color == "own" ? nil : AvatarColor(hex: bodyColor)
		options.eyeColor = mascot.eyeColor == "default" ? nil : AvatarColor(hex: mascot.eyeColor)
		options.depth = Double(mascot.depth)
		options.animation = isStill ? .never : .system
		// The persona view names it.
		options.label = ""
		return Moodbot(options)
	}

	/// A hex colour, or `own` for the shape's own.
	private var bodyColor: String {
		mascot.color == "persona" ? String(format: "#%06x", color.rgb) : mascot.color
	}

	/// The Moodbots state that stands for what the agent is doing, as on the web.
	private var stateName: String {
		switch state {
		case .idle: mascot.expression
		case .listening: "listening"
		// The library's own `thinking` and `blocked` replace the body; these keep it and add a badge.
		case .thinking: "loading"
		case .tool: "working"
		case .speaking: "speaking"
		case .approval: "waiting"
		case .error: "alert"
		case .asleep: "sleeping"
		}
	}
}
