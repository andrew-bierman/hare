import CoreGraphics
import Metal
import SwiftUI

/// Everything a mascot's engine and GPU work runs on.
private let mascotQueue = DispatchQueue(label: "hare.mascot", qos: .userInitiated)

/// A frame ready to draw: the engine's shapes, with the bodies already shaded.
struct MascotPicture: @unchecked Sendable {
	enum Layer {
		case image(CGImage, rect: CGRect, matrix: CGAffineTransform)
		case fill(CGPath, matrix: CGAffineTransform, color: String, evenOdd: Bool)
		case gradient(CGPath, matrix: CGAffineTransform, MascotFrameData.Gradient)
	}

	let layers: [Layer]
}

/// One mascot's engine state and sockets. Use it on `mascotQueue` only.
private final class MascotStage: @unchecked Sendable {
	// Both are only touched on `mascotQueue`.
	nonisolated(unsafe) static let engine = MascotEngine()
	nonisolated(unsafe) static let metal = MascotMetal()

	private var id = 0
	private var sockets: (any MTLTexture)?
	/// Set up the first time a fluffy mascot draws.
	nonisolated(unsafe) static let fur = metal.flatMap(MascotFur.init(metal:))

	func picture(
		_ options: MascotEngineOptions, finish: String, pointsPerUnit: CGFloat, milliseconds: Double
	) -> MascotPicture? {
		guard let engine = Self.engine, let metal = Self.metal,
			let configured = engine.configure(id: id, options)
		else { return nil }
		id = configured
		if sockets == nil { sockets = metal.makeSockets() }
		let fluffy = finish == "fluffy"
		// Fluffy draws a mesh; every other finish marches a distance field.
		let body = fluffy
			? nil : metal.body("\(options.shape)|\(options.depth)", bake: { engine.volume(id: configured) })
		guard let sockets, fluffy || body != nil, let data = engine.frame(id: id, milliseconds: milliseconds)
		else { return nil }
		for (slot, mark) in data.tiles.enumerated() {
			guard let mark, let tile = MascotSocket.tile(mark) else { continue }
			tile.withUnsafeBytes { bytes in
				sockets.replace(
					region: MTLRegionMake2D(slot * MascotMetal.tile, 0, MascotMetal.tile, MascotMetal.tile),
					mipmapLevel: 0, withBytes: bytes.baseAddress!, bytesPerRow: MascotMetal.tile)
			}
		}

		var layers: [MascotPicture.Layer] = []
		for item in data.items {
			let m = item.matrix
			let matrix = CGAffineTransform(a: m[0], b: m[1], c: m[2], d: m[3], tx: m[4], ty: m[5])
			switch item.kind {
			case "body":
				if fluffy {
					// Full detail as the web has it: 1x here is a device pixel.
					let scale = min(6, max(0.25, Double(pointsPerUnit) * 3))
					let coat = Self.fur?.coat("\(options.shape)|\(options.depth)", scale: scale) {
						engine.fur(id: configured, scale: $0)
					}
					if let coat,
						let image = Self.fur?.render(
							coat, data: data, color: data.color, ink: data.ink, sockets: sockets, scale: scale,
							dye: engine.dye)
					{
						let radius = coat.radius * (item.scale ?? 1)
						let rect = CGRect(
							x: coat.centre[0] - radius, y: coat.centre[1] - radius, width: 2 * radius, height: 2 * radius)
						layers.append(.image(image, rect: rect, matrix: matrix))
					}
					continue
				}
				guard let body else { continue }
				let volume = body.volume
				let radius = volume.radius * (item.scale ?? 1)
				let pixels = Self.pixels(2 * volume.radius * pointsPerUnit)
				var uniforms = MascotMetal.Uniforms()
				uniforms.set(volume.boxMin, at: 0)
				uniforms.set(volume.boxSpan, at: 16)
				uniforms.set(volume.voxelStep, at: 32)
				uniforms.set([Float(volume.centre[0]), Float(volume.centre[1]), 0], at: 48)
				uniforms.set([Float(volume.radius), Float(volume.halfDepth), Float(volume.bottomY)], at: 60)
				uniforms.set([Float(2 * volume.radius) / Float(pixels)], at: 72)
				for column in 0..<3 {
					uniforms.set(Array(data.view[(column * 3)..<(column * 3 + 3)]), at: 96 + column * 16)
				}
				uniforms.set(Self.rgb(data.color), at: 144)
				uniforms.set(Self.rgb(data.ink), at: 160)
				uniforms.set(data.regions, at: 176)
				uniforms.set(Array(data.sizes[0..<2]), at: 208)
				uniforms.set(Array(data.sizes[2..<4]), at: 224)
				if let image = metal.render(
					finish: finish, uniforms: uniforms, body: body, sockets: sockets, pixels: pixels)
				{
					let rect = CGRect(
						x: volume.centre[0] - radius, y: volume.centre[1] - radius,
						width: 2 * radius, height: 2 * radius)
					layers.append(.image(image, rect: rect, matrix: matrix))
				}
			case "fill":
				let color = item.color ?? data.color
				if let box = item.round, fluffy {
					let aspect = (box.h / box.w * 10).rounded() / 10
					let unit = box.w / 24
					let scale = min(6, max(0.25, Double(pointsPerUnit * unit) * 3))
					let coat = Self.fur?.coat("capsule|\(aspect)", scale: scale) {
						engine.capsuleFur(aspect: aspect, scale: $0)
					}
					if let coat,
						let image = Self.fur?.render(
							coat, data: nil, color: color, ink: color, sockets: sockets, scale: scale, dye: engine.dye)
					{
						let half = coat.radius * unit
						layers.append(
							.image(image, rect: CGRect(x: -half, y: -half, width: 2 * half, height: 2 * half), matrix: matrix))
						continue
					}
				}
				if let box = item.round, !fluffy {
					// A ball or bar of a state's mark, shaded as a capsule of the same aspect.
					let model = 12.0
					let halfHeight = model * box.h / box.w
					let radius = (model * model * 2 + halfHeight * halfHeight).squareRoot().rounded(.up) + 4
					let unit = box.w / (2 * model)
					let pixels = Self.pixels(2 * radius * unit * pointsPerUnit)
					var uniforms = MascotMetal.Uniforms()
					uniforms.set([Float(radius), Float(model), Float(halfHeight)], at: 60)
					uniforms.set([Float(2 * radius) / Float(pixels)], at: 72)
					uniforms.set(Int32(1), at: 76)
					uniforms.set([Float(model), Float(max(0, halfHeight - model))], at: 80)
					for (column, values) in [[1, 0, 0], [0, 1, 0], [0, 0, 1]].enumerated() {
						uniforms.set(values.map(Float.init), at: 96 + column * 16)
					}
					uniforms.set(Self.rgb(color), at: 144)
					uniforms.set(Self.rgb(color), at: 160)
					if let image = metal.render(
						finish: finish, uniforms: uniforms, body: nil, sockets: sockets, pixels: pixels)
					{
						let half = radius * unit
						layers.append(
							.image(image, rect: CGRect(x: -half, y: -half, width: 2 * half, height: 2 * half), matrix: matrix))
						continue
					}
				}
				layers.append(
					.fill(.mascot(item.polys ?? []), matrix: matrix, color: color, evenOdd: item.evenOdd ?? false))
			default:
				if let gradient = item.gradient {
					layers.append(.gradient(.mascot(item.polys ?? []), matrix: matrix, gradient))
				}
			}
		}
		return MascotPicture(layers: layers)
	}

	deinit {
		let id = id
		if id != 0 { mascotQueue.async { Self.engine?.destroy(id: id) } }
	}

	private static func pixels(_ points: CGFloat) -> Int {
		// Device pixels, at most what a large persona on a 3x screen needs.
		min(768, max(32, Int((points * 3).rounded(.up))))
	}

	private static func rgb(_ hex: String) -> [Float] {
		let value = UInt32(hex.dropFirst(), radix: 16) ?? 0
		return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff].map { Float($0) / 255 }
	}
}

/// A mascot in one of Moodbots' shaded finishes, drawn natively: the library's engine works out the pose,
/// Metal shades the body with its shader, and SwiftUI draws the ribbons and props over it.
struct NativeMascot: View {
	/// How far past its frame a mascot draws, for its props and hops.
	private static let reach: CGFloat = 1.5

	let options: MascotEngineOptions
	let finish: String
	@State private var stage = MascotStage()
	@State private var picture: MascotPicture?

	private struct Key: Equatable {
		let options: MascotEngineOptions
		let finish: String
		let side: CGFloat
	}

	var body: some View {
		GeometryReader { proxy in
			let side = min(proxy.size.width, proxy.size.height)
			Canvas { context, size in
				guard let picture else { return }
				let unit = side / 100
				let inset = (size.width - side) / 2
				for layer in picture.layers {
					var layerContext = context
					layerContext.translateBy(x: inset, y: inset)
					layerContext.scaleBy(x: unit, y: unit)
					Self.draw(layer, in: &layerContext)
				}
			}
			.frame(width: side * Self.reach, height: side * Self.reach)
			.position(x: proxy.size.width / 2, y: proxy.size.height / 2)
			.task(id: Key(options: options, finish: finish, side: side)) {
				await run(side: side)
			}
		}
		.accessibilityHidden(true)
	}

	/// Frames until the view goes: 30 a second, or one for a still.
	private func run(side: CGFloat) async {
		guard side > 0 else { return }
		let start = Date()
		let stage = stage
		let options = options
		let finish = finish
		var due = DispatchTime.now()
		repeat {
			// A still is a state's calm pose, reached at once.
			let milliseconds = Date().timeIntervalSince(start) * 1000
			let next = await withCheckedContinuation { continuation in
				mascotQueue.asyncAfter(deadline: due) {
					continuation.resume(
						returning: stage.picture(
							options, finish: finish, pointsPerUnit: side / 100, milliseconds: milliseconds))
				}
			}
			if Task.isCancelled { return }
			picture = next
			// A frame that ran long is followed at once, never by a backlog.
			due = max(.now(), due + .milliseconds(33))
		} while !options.still && !Task.isCancelled
	}

	private static func draw(_ layer: MascotPicture.Layer, in context: inout GraphicsContext) {
		switch layer {
		case .image(let image, let rect, let matrix):
			context.concatenate(matrix)
			context.draw(Image(decorative: image, scale: 1), in: rect)
		case .fill(let path, let matrix, let color, let evenOdd):
			context.concatenate(matrix)
			context.fill(Path(path), with: .color(Color(mascotHex: color)), style: FillStyle(eoFill: evenOdd))
		case .gradient(let path, let matrix, let gradient):
			context.concatenate(matrix)
			context.fill(
				Path(path),
				with: .linearGradient(
					Gradient(colors: gradient.stops.map { Color(mascotHex: $0) }),
					startPoint: CGPoint(x: gradient.x1, y: gradient.y1),
					endPoint: CGPoint(x: gradient.x2, y: gradient.y2)))
		}
	}
}

extension Color {
	fileprivate init(mascotHex hex: String) {
		self.init(hex: UInt32(hex.dropFirst(), radix: 16) ?? 0)
	}
}
