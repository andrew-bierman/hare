import CoreGraphics
import Foundation
import Metal

/// Moodbots' fluffy finish: the body's surface, shells of pile lifted off it and single strands, with the
/// web renderer's draws and textures. Use it on the mascot queue only.
final class MascotFur {
	/// A coat on the GPU.
	struct Mesh {
		let vertices, indices, roots: any MTLBuffer
		let body, shell: [Int]
		let shells, drawnShells, strands: Int
		let strandWidth: Double
		let centre, extent: [Double]
		let radius: Double
	}

	private static let dyeSize = 96

	private let metal: MascotMetal
	private let surfacePipeline, strandPipeline: any MTLRenderPipelineState
	private let depthState: any MTLDepthStencilState
	private let fibres, roots: any MTLTexture
	private let tiling: any MTLSamplerState
	private let offsets: [String: [String: Int]]
	private var meshes: [String: Mesh] = [:]
	private var dyes: [String: any MTLTexture] = [:]

	init?(metal: MascotMetal) {
		let device = metal.device
		guard let library = metal.library("fluffy"),
			let url = Bundle.main.url(forResource: "fluffy-uniforms", withExtension: "json"),
			let json = try? Data(contentsOf: url),
			let offsets = try? JSONDecoder().decode([String: [String: Int]].self, from: json)
		else { return nil }

		func pipeline(strands: Bool) -> (any MTLRenderPipelineState)? {
			let layout = MTLVertexDescriptor()
			let formats: [(MTLVertexFormat, Int)] = [(.float3, 0), (.float3, 12), (.float2, 24)]
			for (index, format) in formats.enumerated() {
				layout.attributes[index].format = format.0
				layout.attributes[index].offset = format.1
				layout.attributes[index].bufferIndex = 1
			}
			if strands {
				layout.layouts[1].stride = 32
				layout.layouts[1].stepFunction = .perInstance
			} else {
				// The surface has no random seeds; the shader reads zeros.
				layout.layouts[1].stride = 24
				layout.attributes[2].bufferIndex = 2
				layout.attributes[2].offset = 0
				layout.layouts[2].stride = 8
				layout.layouts[2].stepFunction = .constant
				layout.layouts[2].stepRate = 0
			}
			let descriptor = MTLRenderPipelineDescriptor()
			descriptor.vertexFunction = library.makeFunction(name: "fluffy_vert")
			descriptor.fragmentFunction = library.makeFunction(name: "fluffy_frag")
			descriptor.vertexDescriptor = layout
			descriptor.rasterSampleCount = 4
			descriptor.colorAttachments[0].pixelFormat = .rgba8Unorm
			descriptor.depthAttachmentPixelFormat = .depth32Float
			return try? device.makeRenderPipelineState(descriptor: descriptor)
		}
		let depth = MTLDepthStencilDescriptor()
		depth.depthCompareFunction = .lessEqual
		depth.isDepthWriteEnabled = true
		let repeating = MTLSamplerDescriptor()
		repeating.minFilter = .linear
		repeating.magFilter = .linear
		repeating.mipFilter = .linear
		repeating.sAddressMode = .repeat
		repeating.tAddressMode = .repeat
		repeating.rAddressMode = .repeat
		guard let surface = pipeline(strands: false), let strand = pipeline(strands: true),
			let depthState = device.makeDepthStencilState(descriptor: depth),
			let tiling = device.makeSamplerState(descriptor: repeating),
			let fibres = Self.fibreTile(device), let roots = Self.rootVolume(device),
			let commands = metal.queue.makeCommandBuffer(), let blit = commands.makeBlitCommandEncoder()
		else { return nil }
		blit.generateMipmaps(for: fibres)
		blit.generateMipmaps(for: roots)
		blit.endEncoding()
		commands.commit()
		self.metal = metal
		self.offsets = offsets
		surfacePipeline = surface
		strandPipeline = strand
		self.depthState = depthState
		self.tiling = tiling
		self.fibres = fibres
		self.roots = roots
	}

	/// Seeded as the web seeds it, so the pile is the same everywhere.
	private struct Random {
		var seed: UInt32
		mutating func next() -> Double {
			seed = seed &* 1_664_525 &+ 1_013_904_223
			return Double(seed) / 4_294_967_296
		}
	}

	/// A tileable square of short curved fibres.
	private static func fibreTile(_ device: any MTLDevice) -> (any MTLTexture)? {
		let size = 128
		var pixels = [UInt8](repeating: 0, count: size * size * 4)
		let drawn: Bool = pixels.withUnsafeMutableBytes { buffer in
			guard let context = CGContext(
				data: buffer.baseAddress, width: size, height: size, bitsPerComponent: 8, bytesPerRow: size * 4,
				space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
			else { return false }
			context.translateBy(x: 0, y: CGFloat(size))
			context.scaleBy(x: 1, y: -1)
			context.setFillColor(gray: 37 / 255, alpha: 1)
			context.fill(CGRect(x: 0, y: 0, width: size, height: size))
			context.setLineCap(.round)
			var random = Random(seed: 9213)
			for _ in 0..<1400 {
				let x = random.next() * 128
				let y = random.next() * 128
				let angle = 2.4 * sin(y * .pi / 32) + 1.4 * cos(x * .pi / 32) + (random.next() - 0.5) * 3.3
				let dx = cos(angle)
				let dy = sin(angle)
				let length = 3 + random.next() * 8
				let curl = (random.next() - 0.5) * length
				context.setStrokeColor(gray: (55 + 200 * random.next()).rounded() / 255, alpha: 1)
				context.setLineWidth(0.8 + random.next() * 1.5)
				for ox in [-128.0, 0, 128] {
					for oy in [-128.0, 0, 128] {
						if x + ox < -12 || x + ox > 140 || y + oy < -12 || y + oy > 140 { continue }
						context.move(to: CGPoint(x: x + ox, y: y + oy))
						context.addQuadCurve(
							to: CGPoint(x: x + ox + dx * length, y: y + oy + dy * length),
							control: CGPoint(
								x: x + ox + dx * length * 0.5 - dy * curl, y: y + oy + dy * length * 0.5 + dx * curl))
						context.strokePath()
					}
				}
			}
			return true
		}
		let descriptor = MTLTextureDescriptor.texture2DDescriptor(
			pixelFormat: .rgba8Unorm, width: size, height: size, mipmapped: true)
		guard drawn, let texture = device.makeTexture(descriptor: descriptor) else { return nil }
		texture.replace(
			region: MTLRegionMake2D(0, 0, size, size), mipmapLevel: 0, withBytes: pixels, bytesPerRow: size * 4)
		return texture
	}

	/// Random root density in a repeating cube.
	private static func rootVolume(_ device: any MTLDevice) -> (any MTLTexture)? {
		let side = 64
		var seed: UInt32 = 73021
		let values: [UInt8] = (0..<(side * side * side)).map { _ in
			seed = seed &* 1_664_525 &+ 1_013_904_223
			return UInt8(seed >> 24)
		}
		let descriptor = MTLTextureDescriptor()
		descriptor.textureType = .type3D
		descriptor.pixelFormat = .r8Unorm
		descriptor.width = side
		descriptor.height = side
		descriptor.depth = side
		descriptor.mipmapLevelCount = 7
		guard let texture = device.makeTexture(descriptor: descriptor) else { return nil }
		texture.replace(
			region: MTLRegionMake3D(0, 0, 0, side, side, side), mipmapLevel: 0, slice: 0, withBytes: values,
			bytesPerRow: side, bytesPerImage: side * side)
		return texture
	}

	/// The mesh of a shape at the detail `scale` asks for, built once.
	func coat(_ key: String, scale: Double, build: (Double) -> MascotCoat?) -> Mesh? {
		// Half steps: a mesh serves nearby sizes.
		let step = max(0.5, (scale * 2).rounded() / 2)
		let name = "\(key)|\(step)"
		if let mesh = meshes[name] { return mesh }
		func buffer(_ data: Data) -> (any MTLBuffer)? {
			data.withUnsafeBytes { metal.device.makeBuffer(bytes: $0.baseAddress!, length: $0.count) }
		}
		guard let coat = build(step), let vertices = buffer(coat.vertices), let indices = buffer(coat.indices),
			let roots = buffer(coat.roots)
		else { return nil }
		if meshes.count >= 8 { meshes.removeAll() }
		let mesh = Mesh(
			vertices: vertices, indices: indices, roots: roots, body: coat.body, shell: coat.shell,
			shells: coat.shells, drawnShells: coat.drawnShells, strands: coat.strands,
			strandWidth: coat.strandWidth, centre: coat.centre, extent: coat.extent, radius: coat.radius)
		meshes[name] = mesh
		return mesh
	}

	private func dyeTexture(_ color: String, ramp: (String) -> [UInt8]) -> (any MTLTexture)? {
		if let texture = dyes[color] { return texture }
		let bytes = ramp(color)
		let descriptor = MTLTextureDescriptor.texture2DDescriptor(
			pixelFormat: .rgba8Unorm, width: Self.dyeSize, height: 1, mipmapped: false)
		guard bytes.count == Self.dyeSize * 4, let texture = metal.device.makeTexture(descriptor: descriptor)
		else { return nil }
		texture.replace(
			region: MTLRegionMake2D(0, 0, Self.dyeSize, 1), mipmapLevel: 0, withBytes: bytes,
			bytesPerRow: Self.dyeSize * 4)
		if dyes.count >= 16 { dyes.removeAll() }
		dyes[color] = texture
		return texture
	}

	/// A uniform block filled by member name, at the offsets the translation reported.
	private struct Block {
		let offsets: [String: Int]
		var bytes = [UInt8](repeating: 0, count: 160)

		mutating func set<T>(_ name: String, _ values: [T], column: Int = 0) {
			guard let offset = offsets[name] else { return }
			bytes.withUnsafeMutableBytes { raw in
				for (index, value) in values.enumerated() {
					raw.storeBytes(
						of: value, toByteOffset: offset + column * 16 + index * MemoryLayout<T>.stride, as: T.self)
				}
			}
		}
	}

	/// The coat as a premultiplied image. `data` carries the eyes and view of a body; a mark has neither.
	func render(
		_ mesh: Mesh, data: MascotFrameData?, color: String, ink: String, sockets: any MTLTexture, scale: Double,
		dye: (String) -> [UInt8]
	) -> CGImage? {
		let pixels = min(768, max(32, Int((2 * mesh.radius * scale).rounded(.up))))
		let device = metal.device
		func target(_ format: MTLPixelFormat, samples: Int, shared: Bool) -> (any MTLTexture)? {
			let descriptor = MTLTextureDescriptor.texture2DDescriptor(
				pixelFormat: format, width: pixels, height: pixels, mipmapped: false)
			descriptor.usage = [.renderTarget]
			descriptor.storageMode = shared ? .shared : .private
			descriptor.sampleCount = samples
			if samples > 1 { descriptor.textureType = .type2DMultisample }
			return device.makeTexture(descriptor: descriptor)
		}
		guard let dyed = dyeTexture(color, ramp: dye), let multisampled = target(.rgba8Unorm, samples: 4, shared: false),
			let resolved = target(.rgba8Unorm, samples: 1, shared: true),
			let depth = target(.depth32Float, samples: 4, shared: false),
			let commands = metal.queue.makeCommandBuffer()
		else { return nil }

		var vertex = Block(offsets: offsets["vert"] ?? [:])
		var fragment = Block(offsets: offsets["frag"] ?? [:])
		let view: [Float] = data?.view ?? [1, 0, 0, 0, 1, 0, 0, 0, 1]
		for column in 0..<3 {
			let values = Array(view[(column * 3)..<(column * 3 + 3)])
			vertex.set("view", values, column: column)
			fragment.set("view", values, column: column)
		}
		vertex.set("pivot", [Float(mesh.centre[0]), Float(mesh.centre[1]), 0])
		vertex.set("extent", mesh.extent.map(Float.init))
		vertex.set("radius", [Float(mesh.radius)])
		vertex.set("strandWidth", [Float(mesh.strandWidth)])
		if let data {
			for name in ["eyeRegion", "eyeSize"] {
				for slot in 0..<2 {
					let values = name == "eyeRegion"
						? Array(data.regions[(slot * 4)..<(slot * 4 + 4)]) : Array(data.sizes[(slot * 2)..<(slot * 2 + 2)])
					vertex.set(name, values, column: slot)
					fragment.set(name, values, column: slot)
				}
			}
		}
		fragment.set("color", Self.rgb(color))
		fragment.set("ink", Self.rgb(ink))

		let pass = MTLRenderPassDescriptor()
		pass.colorAttachments[0].texture = multisampled
		pass.colorAttachments[0].resolveTexture = resolved
		pass.colorAttachments[0].loadAction = .clear
		pass.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
		pass.colorAttachments[0].storeAction = .multisampleResolve
		pass.depthAttachment.texture = depth
		pass.depthAttachment.loadAction = .clear
		pass.depthAttachment.clearDepth = 1
		guard let encoder = commands.makeRenderCommandEncoder(descriptor: pass) else { return nil }
		encoder.setDepthStencilState(depthState)
		encoder.setFrontFacing(.clockwise)
		encoder.setVertexTexture(sockets, index: 0)
		encoder.setVertexSamplerState(metal.sampler, index: 0)
		for (index, texture) in [sockets, fibres, roots, dyed].enumerated() {
			encoder.setFragmentTexture(texture, index: index)
			encoder.setFragmentSamplerState(index == 1 || index == 2 ? tiling : metal.sampler, index: index)
		}

		// `pass` is 0 for the body, 1 for a shell, 2 for the strands.
		func send(_ kind: Int32, shell: Float) {
			vertex.set("pass", [kind])
			vertex.set("shell", [shell])
			fragment.set("pass", [kind])
			fragment.set("shell", [shell])
			encoder.setVertexBytes(vertex.bytes, length: vertex.bytes.count, index: 0)
			encoder.setFragmentBytes(fragment.bytes, length: fragment.bytes.count, index: 0)
		}
		func draw(_ range: [Int]) {
			encoder.drawIndexedPrimitives(
				type: .triangle, indexCount: range[1], indexType: .uint32, indexBuffer: mesh.indices,
				indexBufferOffset: range[0] * 4)
		}
		encoder.setRenderPipelineState(surfacePipeline)
		encoder.setVertexBuffer(mesh.vertices, offset: 0, index: 1)
		encoder.setVertexBytes([Float(0), 0], length: 8, index: 2)
		encoder.setCullMode(.back)
		send(0, shell: 0)
		draw(mesh.body)
		for layer in stride(from: 1, through: mesh.drawnShells, by: 1) {
			send(1, shell: Float(layer) / Float(mesh.shells))
			draw(mesh.shell)
		}
		encoder.setRenderPipelineState(strandPipeline)
		encoder.setVertexBuffer(mesh.roots, offset: 0, index: 1)
		encoder.setCullMode(.none)
		send(2, shell: 0)
		encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 8, instanceCount: mesh.strands)
		encoder.endEncoding()
		commands.commit()
		commands.waitUntilCompleted()
		return MascotMetal.image(resolved)
	}

	private static func rgb(_ hex: String) -> [Float] {
		let value = UInt32(hex.dropFirst(), radix: 16) ?? 0
		return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff].map { Float($0) / 255 }
	}
}
