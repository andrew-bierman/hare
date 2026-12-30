import HareUI
import SwiftUI

enum PersonaState: String, Sendable, Equatable, CaseIterable {
	case idle
	case listening
	case thinking
	case speaking
	case asleep
}

enum PersonaVariant: String, Sendable, Equatable, CaseIterable {
	case obsidian
	case mana
	case opal
	case halo
	case glint
	case command
}

/// Animated organic orb reflecting an agent's live conversational state (`idle`, `listening`,
/// `thinking`, `speaking`, `asleep`), built with pure SwiftUI `TimelineView` and `Canvas`.
/// Pauses its animation loop while `.idle`, `.asleep`, backgrounded, or under Reduce Motion to avoid
/// continuous GPU redraws when no active turn is in flight.
struct PersonaView: View, Equatable {
	let state: PersonaState
	var variant: PersonaVariant = .obsidian
	private let baseSize: CGFloat
	@ScaledMetric private var scaledSize: CGFloat

	@Environment(\.accessibilityReduceMotion) private var reduceMotion
	@Environment(\.colorScheme) private var colorScheme
	@Environment(\.scenePhase) private var scenePhase

	init(state: PersonaState, variant: PersonaVariant = .obsidian, size: CGFloat = 28) {
		self.state = state
		self.variant = variant
		self.baseSize = size
		_scaledSize = ScaledMetric(wrappedValue: size, relativeTo: .title3)
	}

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.state == rhs.state && lhs.variant == rhs.variant && lhs.baseSize == rhs.baseSize
	}

	private var isPaused: Bool {
		reduceMotion || scenePhase != .active || state == .idle || state == .asleep
	}

	var body: some View {
		TimelineView(.animation(minimumInterval: 1.0 / 30.0, paused: isPaused)) { context in
			let elapsed = isPaused ? 0 : context.date.timeIntervalSinceReferenceDate
			Canvas { graphics, canvasSize in
				drawPersona(in: &graphics, size: canvasSize, time: elapsed)
			}
		}
		.frame(width: scaledSize, height: scaledSize)
		.hareSensoryFeedback(.selection, trigger: state)
		.accessibilityHidden(true)
	}

	private func drawPersona(in context: inout GraphicsContext, size: CGSize, time: TimeInterval) {
		let side = min(size.width, size.height)
		let center = CGPoint(x: size.width / 2, y: size.height / 2)
		let baseRadius = side * 0.30
		let palette = palette(for: variant)
		let isAsleep = state == .asleep

		let coreScale: CGFloat = switch state {
		case .idle:
			reduceMotion ? 1.0 : 1.0 + 0.04 * sin(time * 1.8)
		case .listening:
			reduceMotion ? 1.0 : 1.0 + 0.07 * sin(time * 3.4)
		case .thinking:
			reduceMotion ? 1.0 : 0.98 + 0.05 * sin(time * 4.2)
		case .speaking:
			reduceMotion ? 1.04 : 1.0 + 0.12 * sin(time * 6.5)
		case .asleep:
			0.88
		}

		// Ambient glow
		let glowRadius = side * 0.44
		let glowRect = CGRect(
			x: center.x - glowRadius,
			y: center.y - glowRadius,
			width: glowRadius * 2,
			height: glowRadius * 2
		)
		context.fill(
			Path(ellipseIn: glowRect),
			with: .radialGradient(
				Gradient(colors: [
					palette.ring.opacity(isAsleep ? 0.12 : 0.34),
					palette.ring.opacity(0),
				]),
				center: center,
				startRadius: baseRadius * 0.3,
				endRadius: glowRadius
			)
		)

		// State-specific outer ring
		if !reduceMotion {
			switch state {
			case .listening, .speaking:
				let cycle = state == .speaking ? 1.0 : 1.6
				let progress = (time.truncatingRemainder(dividingBy: cycle)) / cycle
				let ringRadius = baseRadius * (1.05 + 0.45 * progress)
				let ringRect = CGRect(
					x: center.x - ringRadius,
					y: center.y - ringRadius,
					width: ringRadius * 2,
					height: ringRadius * 2
				)
				context.stroke(
					Path(ellipseIn: ringRect),
					with: .color(palette.ring.opacity((1.0 - progress) * 0.65)),
					lineWidth: max(1.25, side * (state == .speaking ? 0.045 : 0.035))
				)
			case .thinking:
				let orbitRadius = baseRadius * 1.32
				let startAngle = Angle.radians(time * 4.2)
				let endAngle = startAngle + .degrees(100)
				var arc = Path()
				arc.addArc(
					center: center,
					radius: orbitRadius,
					startAngle: startAngle,
					endAngle: endAngle,
					clockwise: false
				)
				context.stroke(
					arc,
					with: .color(palette.ring.opacity(0.85)),
					style: StrokeStyle(lineWidth: max(1.5, side * 0.05), lineCap: .round)
				)
			case .idle, .asleep:
				break
			}
		}

		// Core orb
		let coreRadius = baseRadius * coreScale
		let coreRect = CGRect(
			x: center.x - coreRadius,
			y: center.y - coreRadius,
			width: coreRadius * 2,
			height: coreRadius * 2
		)
		let highlightCenter = CGPoint(
			x: center.x - coreRadius * 0.28,
			y: center.y - coreRadius * 0.28
		)
		context.fill(
			Path(ellipseIn: coreRect),
			with: .radialGradient(
				Gradient(colors: [palette.highlight, palette.mid, palette.shadow]),
				center: highlightCenter,
				startRadius: 0,
				endRadius: coreRadius * 1.55
			)
		)
		context.stroke(
			Path(ellipseIn: coreRect),
			with: .color(palette.ring.opacity(isAsleep ? 0.22 : 0.55)),
			lineWidth: max(0.75, side * 0.025)
		)
	}

	private func palette(for variant: PersonaVariant) -> (highlight: Color, mid: Color, shadow: Color, ring: Color) {
		switch variant {
		case .obsidian:
			if colorScheme == .dark {
				(
					HareColors.label.opacity(0.9),
					HareColors.secondaryLabel,
					HareColors.background,
					HareColors.secondaryLabel.opacity(0.8)
				)
			} else {
				(
					HareColors.secondaryBackground,
					HareColors.secondaryLabel,
					HareColors.label.opacity(0.85),
					HareColors.secondaryLabel
				)
			}
		case .mana:
			(
				Color.purple.opacity(0.45),
				Color.indigo,
				Color.indigo.opacity(0.85),
				Color.purple
			)
		case .opal:
			(
				Color.pink.opacity(0.45),
				Color.teal,
				Color.teal.opacity(0.85),
				Color.mint
			)
		case .halo:
			(
				Color.yellow.opacity(0.6),
				HareColors.warning,
				Color.orange.opacity(0.85),
				Color.yellow
			)
		case .glint:
			(
				Color.mint.opacity(0.55),
				HareColors.success,
				Color.green.opacity(0.85),
				Color.mint
			)
		case .command:
			(
				Color.cyan.opacity(0.55),
				HareColors.info,
				Color.blue.opacity(0.85),
				Color.cyan
			)
		}
	}
}
