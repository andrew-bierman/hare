import HareKit
import HareUI
import SwiftUI

/// Who the agent is, in its colour, as the web draws it: the AI Elements Persona orb, or a mascot if the agent
/// has one. Large in an empty chat and in calls, small elsewhere, and moving only while a large one has
/// something to show. A dot of the same colour stands in while the orb loads or when it cannot.
struct AgentPersonaView: View {
	let agentID: Agent.ID
	var state: PersonaState = .idle
	let size: CGFloat
	/// May move; only where the persona is large. An idle one still settles to a held frame.
	var animated = false
	/// Names the persona for VoiceOver; decorative when nil.
	var label: String?
	@Environment(AppModel.self) private var model
	@Environment(\.accessibilityReduceMotion) private var reduceMotion
	@Environment(\.scenePhase) private var scenePhase

	private var color: PersonaColor { model.personaColor(for: agentID) }

	private var isStill: Bool {
		// A looping idle orb keeps the app busy enough that taps on an empty chat's Send miss.
		!animated || reduceMotion || scenePhase != .active || state == .idle || state == .asleep || state == .error
	}

	var body: some View {
		let persona = ZStack(alignment: .bottomTrailing) {
			Group {
				if let mascot = model.personaMascot(for: agentID) {
					// Props reach outside the avatar's own box.
					MascotPersona(mascot: mascot, color: color, state: state, isStill: isStill)
						.padding(size / 10)
				} else if let file = PersonaAsset.shared.file {
					// The orb does not repaint a new colour on a mounted view, so a new one remounts.
					RivePersona(file: file, color: color, state: state, isStill: isStill)
						.id(color)
						// The file's `color` property is bound, but the native renderer shows no change, so tint the view.
						.colorMultiply(color.tint)
				} else {
					Circle()
						.fill(color.tint)
						.padding(size / 10)
				}
			}
			.opacity(state == .asleep ? 0.4 : 1)
			.frame(width: size, height: size)
			if let mark {
				Image(systemName: mark)
					.resizable()
					.scaledToFit()
					.padding(size * 0.08)
					.frame(width: size * 0.4, height: size * 0.4)
					.foregroundStyle(state == .error ? HareColors.error : HareColors.label)
					.background(HareColors.background, in: Circle())
					.overlay(Circle().strokeBorder(HareColors.separator))
			}
		}
		.task { await PersonaAsset.shared.load() }
		.task(id: agentID) { await model.loadPersona(for: agentID) }

		if let label {
			persona
				.accessibilityElement(children: .ignore)
				.accessibilityLabel("\(label): \(state.label)")
				.accessibilityAddTraits(.isImage)
		} else {
			persona.accessibilityHidden(true)
		}
	}

	/// The states the orb has no motion of its own for get a small mark, as on the web. A mascot draws its
	/// own for trouble and for sleep.
	private var mark: String? {
		let isMascot = model.personaMascot(for: agentID) != nil
		return switch state {
		case .tool: "wrench.fill"
		case .approval: "hand.raised.fill"
		case .error: isMascot ? nil : "exclamationmark.triangle.fill"
		case .asleep: isMascot ? nil : "moon.fill"
		case .idle, .listening, .thinking, .speaking: nil
		}
	}
}

extension PersonaColor {
	/// The persona's colour. The values are the shared definition's, not a view's own literals.
	var tint: Color { Color(hex: rgb) }
}

extension Color {
	init(hex: UInt32) {
		self.init(
			.sRGB, red: Double((hex >> 16) & 0xff) / 255, green: Double((hex >> 8) & 0xff) / 255,
			blue: Double(hex & 0xff) / 255, opacity: 1)
	}
}
