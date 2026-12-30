import HareKit
import HareUI
import SwiftUI

/// Displays an agent's cute persona mascot, resolving its look from `UserDefaults` (device choice)
/// with deterministic FNV-1a fallback to match the web client.
struct AgentPersonaView: View {
	let agentID: Agent.ID
	var state: PersonaState = .idle
	let size: CGFloat
	var label: String? = nil
	var overrideChoice: PersonaChoice? = nil

	@AppStorage private var storedChoiceData: Data?

	init(agentID: Agent.ID, state: PersonaState = .idle, size: CGFloat) {
		self.agentID = agentID
		self.state = state
		self.size = size
		self.label = nil
		self.overrideChoice = nil
		_storedChoiceData = AppStorage("persona.choice.\(agentID)")
	}

	init(agentID: Agent.ID, state: PersonaState = .idle, size: CGFloat, label: String?, overrideChoice: PersonaChoice? = nil) {
		self.agentID = agentID
		self.state = state
		self.size = size
		self.label = label
		self.overrideChoice = overrideChoice
		_storedChoiceData = AppStorage("persona.choice.\(agentID)")
	}

	private var resolvedLook: PersonaLook {
		let choice = overrideChoice ?? storedChoiceData.flatMap { try? JSONDecoder().decode(PersonaChoice.self, from: $0) }
		return PersonaChoice.resolve(choice: choice, agentID: agentID)
	}

	var body: some View {
		PersonaGlyphView(look: resolvedLook, state: state, size: size, label: label)
	}
}

/// Renders a resolved `PersonaLook` directly. Used by `AgentPersonaView` and customiser swatches.
struct PersonaGlyphView: View, Equatable {
	let look: PersonaLook
	var state: PersonaState = .idle
	let size: CGFloat
	var label: String? = nil

	@Environment(\.accessibilityReduceMotion) private var reduceMotion
	@Environment(\.colorScheme) private var colorScheme
	@Environment(\.scenePhase) private var scenePhase
	@State private var isVisible = false

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.look == rhs.look && lhs.state == rhs.state && lhs.size == rhs.size && lhs.label == rhs.label
	}

	private var isPaused: Bool {
		reduceMotion || scenePhase != .active || !isVisible || (state == .idle && size < 40)
	}

	var body: some View {
		let base = TimelineView(.animation(minimumInterval: 1.0 / 24.0, paused: isPaused)) { context in
			let t = isPaused ? 0 : context.date.timeIntervalSinceReferenceDate
			let motion = PersonaMotion.sample(state: state, temperament: look.temperament, time: t)
			ZStack {
				Canvas { graphics, canvasSize in
					let side = min(canvasSize.width, canvasSize.height)
					let scale = side / 100.0
					let fill = PersonaPalette.fill(for: look.color, colorScheme: colorScheme)

					graphics.drawLayer { layer in
						if state == .asleep {
							layer.opacity = 0.6
						}
						let pivot = CGPoint(x: 50 * scale, y: 88 * scale)
						layer.translateBy(x: pivot.x + motion.offsetX * scale, y: pivot.y + motion.offsetY * scale)
						layer.rotate(by: .degrees(motion.rotationDegrees))
						layer.scaleBy(x: motion.scaleX, y: motion.scaleY)
						layer.translateBy(x: -pivot.x, y: -pivot.y)

						if look.shape == .bot {
							layer.stroke(
								PersonaGeometry.antennaPath(scale: scale),
								with: .color(fill),
								style: StrokeStyle(lineWidth: 7 * scale, lineCap: .round)
							)
						}
						layer.fill(PersonaGeometry.bodyPath(for: look.shape, scale: scale), with: .color(fill))
						layer.fill(
							Path(ellipseIn: CGRect(x: 23 * scale, y: 22 * scale, width: 26 * scale, height: 14 * scale)),
							with: .color(PersonaPalette.sheen)
						)

						layer.drawLayer { face in
							if look.shape == .bot {
								face.translateBy(x: 0, y: 4 * scale)
							}
							if state != .error {
								PersonaFaceDrawing.drawCheeks(in: &face, scale: scale)
							}
							PersonaFaceDrawing.drawEyes(in: &face, state: state, temperament: look.temperament, scale: scale, blinkScaleY: motion.blinkScaleY)
							PersonaFaceDrawing.drawMouth(in: &face, state: state, temperament: look.temperament, scale: scale, talkScaleY: motion.talkScaleY)
						}
					}

					drawAmbientMarks(in: &graphics, fill: fill, scale: scale, time: t)
				}
				stateBadgeOverlay
			}
			.frame(width: size, height: size)
		}
		.onAppear { isVisible = true }
		.onDisappear { isVisible = false }

		if let label, !label.isEmpty {
			base
				.accessibilityElement(children: .ignore)
				.accessibilityLabel("\(label): \(state.label)")
		} else {
			base.accessibilityHidden(true)
		}
	}

	private func drawAmbientMarks(in context: inout GraphicsContext, fill: Color, scale: CGFloat, time: TimeInterval) {
		switch state {
		case .listening:
			var waves = Path()
			waves.move(to: CGPoint(x: 5 * scale, y: 38 * scale))
			waves.addQuadCurve(to: CGPoint(x: 5 * scale, y: 62 * scale), control: CGPoint(x: -2 * scale, y: 50 * scale))
			waves.move(to: CGPoint(x: 95 * scale, y: 38 * scale))
			waves.addQuadCurve(to: CGPoint(x: 95 * scale, y: 62 * scale), control: CGPoint(x: 102 * scale, y: 50 * scale))
			waves.move(to: CGPoint(x: -4 * scale, y: 30 * scale))
			waves.addQuadCurve(to: CGPoint(x: -4 * scale, y: 70 * scale), control: CGPoint(x: -15 * scale, y: 50 * scale))
			waves.move(to: CGPoint(x: 104 * scale, y: 30 * scale))
			waves.addQuadCurve(to: CGPoint(x: 104 * scale, y: 70 * scale), control: CGPoint(x: 115 * scale, y: 50 * scale))
			let alpha = reduceMotion ? 1.0 : 0.62 + 0.38 * sin(time * (.pi * 2 / 1.6))
			context.stroke(waves, with: .color(fill.opacity(alpha)), style: StrokeStyle(lineWidth: 4 * scale, lineCap: .round))
		case .thinking:
			let dots: [(CGFloat, CGFloat, CGFloat, Double)] = [
				(78, 14, 4, 0),
				(90, 8, 5, 0.15),
				(103, 0, 6, 0.3),
			]
			for (x, y, r, delay) in dots {
				let alpha = reduceMotion ? 1.0 : 0.62 + 0.38 * sin((time - delay) * (.pi * 2 / 1.2))
				context.fill(
					Path(ellipseIn: CGRect(x: (x - r) * scale, y: (y - r) * scale, width: r * 2 * scale, height: r * 2 * scale)),
					with: .color(fill.opacity(alpha))
				)
			}
		default:
			break
		}
	}

	@ViewBuilder
	private var stateBadgeOverlay: some View {
		let scale = size / 100.0
		switch state {
		case .asleep:
			Image(systemName: "moon.fill")
				.font(.system(size: max(8, 22 * scale), weight: .semibold))
				.foregroundStyle(HareColors.secondaryLabel)
				.position(x: 86 * scale, y: 14 * scale)
		case .tool:
			badge(systemImage: "wrench.fill", fill: HareColors.background, stroke: HareColors.separator, ink: HareColors.label, scale: scale)
		case .approval:
			badge(systemImage: "hand.raised.fill", fill: PersonaPalette.approvalFill, stroke: nil, ink: PersonaPalette.approvalInk, scale: scale)
		case .error:
			badge(systemImage: "exclamationmark.triangle.fill", fill: HareColors.error, stroke: nil, ink: .white, scale: scale)
		default:
			EmptyView()
		}
	}

	private func badge(systemImage: String, fill: Color, stroke: Color?, ink: Color, scale: CGFloat) -> some View {
		ZStack {
			Circle()
				.fill(fill)
				.overlay {
					if let stroke {
						Circle().stroke(stroke, lineWidth: max(0.75, 2 * scale))
					}
				}
			Image(systemName: systemImage)
				.font(.system(size: max(7, 19 * scale), weight: .semibold))
				.foregroundStyle(ink)
		}
		.frame(width: 40 * scale, height: 40 * scale)
		.position(x: 80 * scale, y: 79 * scale)
	}
}

private struct PersonaMotion {
	var scaleX: CGFloat = 1
	var scaleY: CGFloat = 1
	var rotationDegrees: Double = 0
	var offsetX: CGFloat = 0
	var offsetY: CGFloat = 0
	var blinkScaleY: CGFloat = 1
	var talkScaleY: CGFloat = 1

	static func sample(state: PersonaState, temperament: PersonaTemperament, time: TimeInterval) -> PersonaMotion {
		guard time > 0 else { return PersonaMotion() }
		let pace: Double = switch temperament {
		case .calm: 1.0
		case .cheerful: 0.75
		case .focused: 1.3
		}
		let lift: CGFloat = switch temperament {
		case .calm: 2
		case .cheerful: 4
		case .focused: 1
		}
		var m = PersonaMotion()
		if state != .asleep {
			let blinkPeriod = 5.0 * pace
			let phase = time.truncatingRemainder(dividingBy: blinkPeriod) / blinkPeriod
			if phase > 0.94 {
				let b = (phase - 0.94) / 0.06
				m.blinkScaleY = b < 0.5 ? CGFloat(1 - b * 1.8) : CGFloat(0.1 + (b - 0.5) * 1.8)
			}
		}
		switch state {
		case .idle:
			let wave = (1 - cos(time * 2 * .pi / (4 * pace))) / 2
			m.scaleX = 1 + 0.025 * wave
			m.scaleY = 1 - 0.025 * wave
		case .listening:
			let wave = (1 - cos(time * 2 * .pi / (2.6 * pace))) / 2
			m.scaleX = 1 + 0.04 * wave
			m.scaleY = 1 + 0.04 * wave
		case .thinking:
			m.rotationDegrees = 4 * sin(time * 2 * .pi / (2.2 * pace))
		case .tool:
			let wave = (1 - cos(time * 2 * .pi / (0.9 * pace))) / 2
			m.rotationDegrees = 3 * wave
			m.offsetY = lift * wave
		case .speaking:
			let wave = (1 - cos(time * 2 * .pi / (0.9 * pace))) / 2
			m.offsetY = -lift * 1.5 * wave
			m.scaleX = 1 - 0.02 * wave
			m.scaleY = 1 + 0.03 * wave
			let talk = (1 - cos(time * 2 * .pi / 0.84)) / 2
			m.talkScaleY = 0.25 + 0.75 * talk
		case .approval:
			let wave = (1 - cos(time * 2 * .pi / (1.6 * pace))) / 2
			m.offsetY = -lift * 1.5 * wave
			m.scaleX = 1 - 0.02 * wave
			m.scaleY = 1 + 0.03 * wave
		case .error:
			break
		case .asleep:
			let wave = (1 - cos(time * 2 * .pi / 7.0)) / 2
			m.scaleX = 1 + 0.025 * wave
			m.scaleY = 1 - 0.025 * wave
		}
		return m
	}
}
