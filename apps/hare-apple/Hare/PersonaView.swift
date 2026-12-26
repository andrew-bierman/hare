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
struct PersonaView: View {
	let state: PersonaState
	var variant: PersonaVariant = .obsidian
	var size: CGFloat = 28

	@Environment(\.accessibilityReduceMotion) private var reduceMotion
	@Environment(\.colorScheme) private var colorScheme

	var body: some View {
		TimelineView(.animation(minimumInterval: 1.0 / 30.0, paused: reduceMotion || state == .asleep)) { context in
			let elapsed = reduceMotion || state == .asleep ? 0 : context.date.timeIntervalSinceReferenceDate
			Canvas { graphics, canvasSize in
				drawPersona(in: &graphics, size: canvasSize, time: elapsed)
			}
		}
		.frame(width: size, height: size)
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
					Color(red: 0.89, green: 0.91, blue: 0.94),
					Color(red: 0.39, green: 0.45, blue: 0.55),
					Color(red: 0.06, green: 0.09, blue: 0.16),
					Color(red: 0.58, green: 0.64, blue: 0.72)
				)
			} else {
				(
					Color(red: 0.78, green: 0.82, blue: 0.88),
					Color(red: 0.28, green: 0.33, blue: 0.41),
					Color(red: 0.09, green: 0.13, blue: 0.20),
					Color(red: 0.39, green: 0.45, blue: 0.55)
				)
			}
		case .mana:
			(
				Color(red: 0.77, green: 0.71, blue: 0.99),
				Color(red: 0.39, green: 0.40, blue: 0.95),
				Color(red: 0.12, green: 0.11, blue: 0.29),
				Color(red: 0.51, green: 0.55, blue: 0.97)
			)
		case .opal:
			(
				Color(red: 0.98, green: 0.81, blue: 0.91),
				Color(red: 0.37, green: 0.92, blue: 0.83),
				Color(red: 0.07, green: 0.31, blue: 0.29),
				Color(red: 0.40, green: 0.91, blue: 0.98)
			)
		case .halo:
			(
				Color(red: 1.0, green: 0.94, blue: 0.54),
				Color(red: 0.96, green: 0.62, blue: 0.04),
				Color(red: 0.27, green: 0.10, blue: 0.01),
				Color(red: 0.98, green: 0.75, blue: 0.14)
			)
		case .glint:
			(
				Color(red: 0.65, green: 0.95, blue: 0.82),
				Color(red: 0.06, green: 0.73, blue: 0.51),
				Color(red: 0.02, green: 0.31, blue: 0.23),
				Color(red: 0.20, green: 0.83, blue: 0.60)
			)
		case .command:
			(
				Color(red: 0.58, green: 0.77, blue: 0.99),
				Color(red: 0.15, green: 0.39, blue: 0.92),
				Color(red: 0.06, green: 0.09, blue: 0.16),
				Color(red: 0.38, green: 0.65, blue: 0.98)
			)
		}
	}
}
