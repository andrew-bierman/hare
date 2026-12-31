import HareKit
import SwiftUI
import ThinkingOrbs

/// What the agent is doing right now: a small thinking-orbs dot cloud in the agent's colour. The persona
/// says who; this says what. It holds a still frame under Reduce Motion.
struct ActivityOrb: View {
	let color: PersonaColor
	let state: PersonaState
	@Environment(\.colorScheme) private var colorScheme
	@ScaledMetric(relativeTo: .callout) private var size: CGFloat = 24

	private var design: OrbDesign {
		switch state {
		case .tool: .working
		case .speaking: .composing
		default: .solving
		}
	}

	var body: some View {
		// The library draws grey only. Drawn for a dark ground, brightness is depth, so it masks the ink.
		Color(hex: color.inkRGB(dark: colorScheme == .dark))
			.mask {
				ThinkingOrb(design, size: .small, diameter: size)
					.environment(\.colorScheme, .dark)
					.luminanceToAlpha()
			}
			.frame(width: size, height: size)
			.accessibilityHidden(true)
	}
}
