import HareKit
import SwiftUI

enum PersonaFaceDrawing {
	static func eyeMetrics(for temperament: PersonaTemperament) -> (width: CGFloat, height: CGFloat, radius: CGFloat) {
		switch temperament {
		case .calm: (9, 11, 4.5)
		case .cheerful: (10, 15, 5)
		case .focused: (12, 6, 3)
		}
	}

	static func drawCheeks(in context: inout GraphicsContext, scale: CGFloat) {
		var cheeks = Path()
		cheeks.move(to: CGPoint(x: 23 * scale, y: 61 * scale))
		cheeks.addLine(to: CGPoint(x: 30 * scale, y: 61 * scale))
		cheeks.move(to: CGPoint(x: 70 * scale, y: 61 * scale))
		cheeks.addLine(to: CGPoint(x: 77 * scale, y: 61 * scale))
		context.stroke(
			cheeks,
			with: .color(PersonaPalette.cheek),
			style: StrokeStyle(lineWidth: 7 * scale, lineCap: .round)
		)
	}

	static func drawEyes(
		in context: inout GraphicsContext,
		state: PersonaState,
		temperament: PersonaTemperament,
		scale: CGFloat,
		blinkScaleY: CGFloat
	) {
		let strokeStyle = StrokeStyle(lineWidth: 4.5 * scale, lineCap: .round, lineJoin: .round)
		if state == .asleep {
			var lids = Path()
			lids.move(to: CGPoint(x: 32 * scale, y: 48 * scale))
			lids.addQuadCurve(to: CGPoint(x: 44 * scale, y: 48 * scale), control: CGPoint(x: 38 * scale, y: 53 * scale))
			lids.move(to: CGPoint(x: 56 * scale, y: 48 * scale))
			lids.addQuadCurve(to: CGPoint(x: 68 * scale, y: 48 * scale), control: CGPoint(x: 62 * scale, y: 53 * scale))
			context.stroke(lids, with: .color(PersonaPalette.ink), style: strokeStyle)
			return
		}
		if state == .error {
			var crosses = Path()
			for x in [33.0, 57.0] {
				crosses.move(to: CGPoint(x: x * scale, y: 43 * scale))
				crosses.addLine(to: CGPoint(x: (x + 10) * scale, y: 53 * scale))
				crosses.move(to: CGPoint(x: (x + 10) * scale, y: 43 * scale))
				crosses.addLine(to: CGPoint(x: x * scale, y: 53 * scale))
			}
			context.stroke(crosses, with: .color(PersonaPalette.ink), style: strokeStyle)
			return
		}

		let metrics = eyeMetrics(for: temperament)
		var stateOffset = CGPoint.zero
		var stateScaleX: CGFloat = 1
		var stateScaleY: CGFloat = 1
		switch state {
		case .listening: stateScaleX = 1.14; stateScaleY = 1.14
		case .thinking: stateOffset = CGPoint(x: 5, y: -6)
		case .tool: stateOffset = CGPoint(x: 4, y: 3); stateScaleY = 0.62
		case .approval: stateScaleX = 1.24; stateScaleY = 1.24
		default: break
		}

		let eyeW = metrics.width * stateScaleX
		let eyeH = metrics.height * stateScaleY * blinkScaleY
		let eyeR = min(metrics.radius * stateScaleX, eyeH / 2)

		for centerX in [38.0, 62.0] {
			let cx = (centerX + stateOffset.x) * scale
			let cy = (48 + stateOffset.y) * scale
			let rect = CGRect(
				x: cx - (eyeW / 2) * scale,
				y: cy - (eyeH / 2) * scale,
				width: eyeW * scale,
				height: eyeH * scale
			)
			let path = Path(roundedRect: rect, cornerRadius: max(0.5, eyeR * scale))
			context.fill(path, with: .color(PersonaPalette.ink))

			if blinkScaleY > 0.35 {
				let glintR = (metrics.height / 6) * stateScaleX * scale
				let glintCenter = CGPoint(
					x: cx + (metrics.width / 6) * stateScaleX * scale,
					y: cy - (metrics.height / 5) * stateScaleY * blinkScaleY * scale
				)
				context.fill(
					Path(ellipseIn: CGRect(x: glintCenter.x - glintR, y: glintCenter.y - glintR, width: glintR * 2, height: glintR * 2)),
					with: .color(PersonaPalette.glint)
				)
			}
		}
	}

	static func drawMouth(
		in context: inout GraphicsContext,
		state: PersonaState,
		temperament: PersonaTemperament,
		scale: CGFloat,
		talkScaleY: CGFloat
	) {
		if state == .speaking {
			let ry = 6 * talkScaleY * scale
			let rx = 7 * scale
			let rect = CGRect(x: 50 * scale - rx, y: 67 * scale - ry, width: rx * 2, height: ry * 2)
			context.fill(Path(ellipseIn: rect), with: .color(PersonaPalette.ink))
			return
		}
		if state == .approval || state == .listening {
			let r = 3.5 * scale
			let rect = CGRect(x: 50 * scale - r, y: 67 * scale - r, width: r * 2, height: r * 2)
			context.fill(Path(ellipseIn: rect), with: .color(PersonaPalette.ink))
			return
		}
		var mouth = Path()
		switch state {
		case .error:
			mouth.move(to: CGPoint(x: 41 * scale, y: 70 * scale))
			mouth.addQuadCurve(to: CGPoint(x: 59 * scale, y: 70 * scale), control: CGPoint(x: 50 * scale, y: 62 * scale))
		case .thinking, .tool, .asleep:
			mouth.move(to: CGPoint(x: 45 * scale, y: 68 * scale))
			mouth.addLine(to: CGPoint(x: 55 * scale, y: 68 * scale))
		default:
			switch temperament {
			case .calm:
				mouth.move(to: CGPoint(x: 43 * scale, y: 66 * scale))
				mouth.addQuadCurve(to: CGPoint(x: 57 * scale, y: 66 * scale), control: CGPoint(x: 50 * scale, y: 70 * scale))
			case .cheerful:
				mouth.move(to: CGPoint(x: 39 * scale, y: 63 * scale))
				mouth.addQuadCurve(to: CGPoint(x: 61 * scale, y: 63 * scale), control: CGPoint(x: 50 * scale, y: 75 * scale))
			case .focused:
				mouth.move(to: CGPoint(x: 44 * scale, y: 67 * scale))
				mouth.addLine(to: CGPoint(x: 56 * scale, y: 67 * scale))
			}
		}
		context.stroke(
			mouth,
			with: .color(PersonaPalette.ink),
			style: StrokeStyle(lineWidth: 4.5 * scale, lineCap: .round)
		)
	}
}
