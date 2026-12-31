import HareKit
import Moodbots
import SwiftUI

/// The other avatar: a Moodbots mascot (MIT, see THIRD_PARTY_NOTICES.md) in the agent's colour.
struct MascotPersona: View {
	let mascot: PersonaMascot
	let color: PersonaColor
	let state: PersonaState
	let isStill: Bool

	var body: some View {
		Moodbot(
			AvatarShape(stringLiteral: mascot.rawValue), state: avatarState,
			color: AvatarColor(color.tint),
			// The persona view names it.
			animation: isStill ? .never : .system, label: ""
		)
		.allowsHitTesting(false)
	}

	private var avatarState: AvatarState {
		switch state {
		case .idle: .idle
		case .listening: .listening
		// The library's own `thinking` and `blocked` replace the body; these keep it and add a badge.
		case .thinking: .loading
		case .tool: .working
		case .speaking: .speaking
		case .approval: .waiting
		case .error: .alert
		case .asleep: .sleeping
		}
	}
}
