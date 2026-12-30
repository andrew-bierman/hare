import HareKit
import SwiftUI

enum PersonaPalette {
	static let ink = Color(.sRGB, red: 0.0806, green: 0.0785, blue: 0.1377)
	static let sheen = Color.white.opacity(0.2)
	static let glint = Color.white
	static let cheek = Color(.sRGB, red: 0.8959, green: 0.2507, blue: 0.3689, opacity: 0.35)
	static let approvalFill = Color(.sRGB, red: 0.9794, green: 0.7163, blue: 0.1637)
	static let approvalInk = Color(.sRGB, red: 0.199, green: 0.1062, blue: 0.0217)

	static func fill(for color: PersonaColor, colorScheme: ColorScheme) -> Color {
		switch color {
		case .graphite:
			if colorScheme == .dark {
				Color(.sRGB, red: 0.5444, green: 0.5453, blue: 0.585)
			} else {
				Color(.sRGB, red: 0.6401, green: 0.641, blue: 0.682)
			}
		case .indigo:
			Color(.sRGB, red: 0.5148, green: 0.5579, blue: 0.9304)
		case .teal:
			Color(.sRGB, red: 0.2459, green: 0.7539, blue: 0.7537)
		case .green:
			Color(.sRGB, red: 0.4113, green: 0.7594, blue: 0.4947)
		case .amber:
			Color(.sRGB, red: 0.9745, green: 0.6745, blue: 0.2389)
		case .rose:
			Color(.sRGB, red: 0.9454, green: 0.5, blue: 0.5784)
		}
	}
}

/// Body geometry in a 100×100 coordinate space, matching the web SVG paths exactly.
enum PersonaGeometry {
	static func bodyPath(for shape: PersonaShape, scale: CGFloat) -> Path {
		var path = Path()
		switch shape {
		case .orb:
			path.addEllipse(in: CGRect(x: 10, y: 10, width: 80, height: 80))
		case .pebble:
			path.move(to: CGPoint(x: 52, y: 12))
			path.addCurve(to: CGPoint(x: 92, y: 49), control1: CGPoint(x: 79, y: 12), control2: CGPoint(x: 92, y: 26))
			path.addCurve(to: CGPoint(x: 50, y: 88), control1: CGPoint(x: 92, y: 72), control2: CGPoint(x: 79, y: 88))
			path.addCurve(to: CGPoint(x: 9, y: 52), control1: CGPoint(x: 21, y: 88), control2: CGPoint(x: 9, y: 74))
			path.addCurve(to: CGPoint(x: 52, y: 12), control1: CGPoint(x: 9, y: 30), control2: CGPoint(x: 25, y: 12))
			path.closeSubpath()
		case .ghost:
			path.move(to: CGPoint(x: 50, y: 10))
			path.addCurve(to: CGPoint(x: 86, y: 50), control1: CGPoint(x: 72, y: 10), control2: CGPoint(x: 86, y: 27))
			path.addLine(to: CGPoint(x: 86, y: 85))
			path.addCurve(to: CGPoint(x: 78, y: 88), control1: CGPoint(x: 86, y: 90), control2: CGPoint(x: 81, y: 91))
			path.addLine(to: CGPoint(x: 72, y: 83))
			path.addLine(to: CGPoint(x: 63, y: 90))
			path.addCurve(to: CGPoint(x: 58, y: 90), control1: CGPoint(x: 61, y: 91), control2: CGPoint(x: 60, y: 91))
			path.addLine(to: CGPoint(x: 50, y: 83))
			path.addLine(to: CGPoint(x: 42, y: 90))
			path.addCurve(to: CGPoint(x: 37, y: 90), control1: CGPoint(x: 40, y: 91), control2: CGPoint(x: 39, y: 91))
			path.addLine(to: CGPoint(x: 28, y: 83))
			path.addLine(to: CGPoint(x: 22, y: 88))
			path.addCurve(to: CGPoint(x: 14, y: 85), control1: CGPoint(x: 19, y: 91), control2: CGPoint(x: 14, y: 90))
			path.addLine(to: CGPoint(x: 14, y: 50))
			path.addCurve(to: CGPoint(x: 50, y: 10), control1: CGPoint(x: 14, y: 27), control2: CGPoint(x: 28, y: 10))
			path.closeSubpath()
		case .bot:
			path.addRoundedRect(in: CGRect(x: 10, y: 18, width: 80, height: 70), cornerSize: CGSize(width: 22, height: 22))
		}
		return path.applying(CGAffineTransform(scaleX: scale, y: scale))
	}

	static func antennaPath(scale: CGFloat) -> Path {
		var path = Path()
		path.move(to: CGPoint(x: 50, y: 19))
		path.addLine(to: CGPoint(x: 50, y: 6))
		return path.applying(CGAffineTransform(scaleX: scale, y: scale))
	}
}
