import CoreGraphics
import Foundation

/// An eye's socket as the shader reads it: a signed distance to the eye's seated contour. A port of
/// `socketTile` in Moodbots' `dom/materials/socket.ts`, with CoreGraphics where the web has a canvas.
enum MascotSocket {
	static func tile(_ mark: MascotFrameData.Mark) -> [UInt8]? {
		let size = MascotMetal.tile
		var rgba = [UInt8](repeating: 0, count: size * size)
		let scale = Double(size) / mark.span
		let drawn: Bool = rgba.withUnsafeMutableBytes { buffer in
			guard let context = CGContext(
				data: buffer.baseAddress, width: size, height: size, bitsPerComponent: 8, bytesPerRow: size,
				space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.alphaOnly.rawValue)
			else { return false }
			// Down is positive, as on the web's canvas.
			context.translateBy(x: 0, y: CGFloat(size))
			context.scaleBy(x: 1, y: -1)
			context.translateBy(x: Double(size) / 2 - mark.cx * scale, y: Double(size) / 2 - mark.cy * scale)
			context.scaleBy(x: scale, y: scale)
			context.translateBy(x: mark.cx, y: mark.cy)
			context.scaleBy(x: 1, y: mark.exposure)
			context.translateBy(x: -mark.cx, y: -mark.cy)
			context.setLineCap(.round)
			if let pill = mark.pill {
				let radius = min(pill[4], pill[2] / 2, pill[3] / 2)
				context.addPath(CGPath(
					roundedRect: CGRect(x: pill[0], y: pill[1], width: pill[2], height: pill[3]),
					cornerWidth: radius, cornerHeight: radius, transform: nil))
				context.fillPath()
			} else if let polys = mark.polys {
				context.addPath(.mascot(polys, closed: mark.stroke == nil))
				if let stroke = mark.stroke {
					context.setLineWidth(stroke)
					context.strokePath()
				} else {
					context.fillPath()
				}
			}
			return true
		}
		guard drawn else { return nil }

		// Round out the stadium's straight sides into a soft bead, with a slight cant.
		var coverage = [UInt8](repeating: 0, count: size * size)
		let cap = min(1, mark.w / mark.h)
		let half = Double(size) / 2
		for y in 0..<size {
			let v = min(0.9999, abs((Double(y) + 0.5 - half) / ((scale * mark.h * mark.exposure) / 2)))
			let capY = max(0, (v - 1 + cap) / cap)
			let stadium = (1 - capY * capY).squareRoot()
			let oval = pow(1 - pow(v, 2.2), 1 / 2.2)
			let taper = mark.h > mark.w ? min(1, oval / stadium) : 1
			let cant = 0.04 * max(0, 1 - cap) * (Double(y) + 0.5 - half)
			for x in 0..<size {
				let source = (Double(x) + 0.5 - half - cant) / taper + half - 0.5
				let i = Int(source.rounded(.down))
				guard i >= 0, i + 1 < size else { continue }
				let a = Double(rgba[y * size + i])
				let b = Double(rgba[y * size + i + 1])
				coverage[y * size + x] = UInt8((a + (b - a) * (source - Double(i))).rounded())
			}
		}

		var distance = [Double](repeating: Double(size), count: size * size)
		for i in (size + 1)..<(size * size - size - 1) {
			let a = Double(coverage[i]) / 255
			let inside = a >= 0.5
			if (a > 0 && a < 1) || (coverage[i - 1] >= 128) != inside || (coverage[i + 1] >= 128) != inside
				|| (coverage[i - size] >= 128) != inside || (coverage[i + size] >= 128) != inside
			{
				distance[i] = abs(a - 0.5)
			}
		}
		let diagonal = 2.0.squareRoot()
		for step in [1, -1] {
			for j in 1..<(size - 1) {
				for k in 1..<(size - 1) {
					let i = step == 1 ? j * size + k : (size - 1 - j) * size + size - 1 - k
					let previous = i - size * step
					distance[i] = min(
						distance[i], distance[i - step] + 1, distance[previous] + 1,
						distance[previous - 1] + diagonal, distance[previous + 1] + diagonal)
				}
			}
		}
		return distance.indices.map { i in
			let signed = (coverage[i] >= 128 ? -1.0 : 1.0) * distance[i] / scale
			return UInt8((255 * max(0, min(1, 0.5 + signed / (2 * mark.pad)))).rounded())
		}
	}
}

extension CGPath {
	/// The engine's flattened outlines.
	static func mascot(_ polys: [[[Double]]], closed: Bool = true) -> CGPath {
		let path = CGMutablePath()
		for poly in polys where !poly.isEmpty {
			path.addLines(between: poly.map { CGPoint(x: $0[0], y: $0[1]) })
			if closed { path.closeSubpath() }
		}
		return path
	}
}
