import CoreGraphics
import Foundation
import Metal

/// A body ready to shade: its distance field on the GPU.
struct MascotBody {
	let volume: MascotVolume
	let texture: any MTLTexture
}

/// Runs the translated finishes. One per app; use it on `MascotQueue` only.
final class MascotMetal {
	/// The two eyes' sockets, side by side; each mascot owns one.
	static let tile = 96

	let device: any MTLDevice
	let queue: any MTLCommandQueue
	/// A shader file compiled, by name. Kept by the system across launches too.
	private var libraries: [String: any MTLLibrary] = [:]
	let sampler: any MTLSamplerState
	private let noVolume: any MTLTexture
	private var pipelines: [String: any MTLRenderPipelineState] = [:]
	private var bodies: [String: MascotBody] = [:]

	init?() {
		guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue() else {
			return nil
		}
		let filtering = MTLSamplerDescriptor()
		filtering.minFilter = .linear
		filtering.magFilter = .linear
		filtering.sAddressMode = .clampToEdge
		filtering.tAddressMode = .clampToEdge
		filtering.rAddressMode = .clampToEdge
		guard let sampler = device.makeSamplerState(descriptor: filtering),
			let noVolume = Self.volumeTexture(device, width: 1, height: 1, depth: 1, data: Data(count: 2))
		else { return nil }
		self.device = device
		self.queue = queue
		self.sampler = sampler
		self.noVolume = noVolume
	}

	private static func volumeTexture(
		_ device: any MTLDevice, width: Int, height: Int, depth: Int, data: Data
	) -> (any MTLTexture)? {
		let descriptor = MTLTextureDescriptor()
		descriptor.textureType = .type3D
		descriptor.pixelFormat = .r16Float
		descriptor.width = width
		descriptor.height = height
		descriptor.depth = depth
		guard let texture = device.makeTexture(descriptor: descriptor) else { return nil }
		data.withUnsafeBytes { bytes in
			texture.replace(
				region: MTLRegionMake3D(0, 0, 0, width, height, depth), mipmapLevel: 0, slice: 0,
				withBytes: bytes.baseAddress!, bytesPerRow: width * 2, bytesPerImage: width * height * 2)
		}
		return texture
	}

	/// The body of a shape at a depth, baked once.
	func body(_ key: String, bake: () -> MascotVolume?) -> MascotBody? {
		if let body = bodies[key] { return body }
		guard let volume = bake(),
			let texture = Self.volumeTexture(
				device, width: volume.width, height: volume.height, depth: volume.depth, data: volume.data)
		else { return nil }
		// Each is under a megabyte; a picker scrolled end to end should not keep them all.
		if bodies.count >= 16 { bodies.removeAll() }
		let body = MascotBody(volume: volume, texture: texture)
		bodies[key] = body
		return body
	}

	func makeSockets() -> (any MTLTexture)? {
		let descriptor = MTLTextureDescriptor.texture2DDescriptor(
			pixelFormat: .r8Unorm, width: 2 * Self.tile, height: Self.tile, mipmapped: false)
		return device.makeTexture(descriptor: descriptor)
	}

	func library(_ name: String) -> (any MTLLibrary)? {
		if let library = libraries[name] { return library }
		guard let url = Bundle.main.url(forResource: name, withExtension: "msl"),
			let source = try? String(contentsOf: url, encoding: .utf8),
			let library = try? device.makeLibrary(source: source, options: nil)
		else { return nil }
		libraries[name] = library
		return library
	}

	private func pipeline(_ finish: String) -> (any MTLRenderPipelineState)? {
		if let pipeline = pipelines[finish] { return pipeline }
		let descriptor = MTLRenderPipelineDescriptor()
		descriptor.vertexFunction = library("Mascot")?.makeFunction(name: "mascot_vertex")
		descriptor.fragmentFunction = library(finish)?.makeFunction(name: "\(finish)_fragment")
		descriptor.colorAttachments[0].pixelFormat = .rgba8Unorm
		guard descriptor.fragmentFunction != nil,
			let pipeline = try? device.makeRenderPipelineState(descriptor: descriptor)
		else { return nil }
		pipelines[finish] = pipeline
		return pipeline
	}

	/// The shader's uniform block, at the offsets spirv-cross reports for all five finishes.
	struct Uniforms {
		var bytes = [UInt8](repeating: 0, count: 240)

		mutating func set(_ values: [Float], at offset: Int) {
			bytes.withUnsafeMutableBytes { raw in
				for (index, value) in values.enumerated() {
					raw.storeBytes(of: value, toByteOffset: offset + index * 4, as: Float.self)
				}
			}
		}

		mutating func set(_ value: Int32, at offset: Int) {
			bytes.withUnsafeMutableBytes { $0.storeBytes(of: value, toByteOffset: offset, as: Int32.self) }
		}
	}

	/// Shades one body or mark into a premultiplied image `pixels` square.
	func render(
		finish: String, uniforms: Uniforms, body: MascotBody?, sockets: any MTLTexture, pixels: Int
	) -> CGImage? {
		let descriptor = MTLTextureDescriptor.texture2DDescriptor(
			pixelFormat: .rgba8Unorm, width: pixels, height: pixels, mipmapped: false)
		descriptor.usage = [.renderTarget]
		descriptor.storageMode = .shared
		guard let pipeline = pipeline(finish), let target = device.makeTexture(descriptor: descriptor),
			let commands = queue.makeCommandBuffer()
		else { return nil }
		let pass = MTLRenderPassDescriptor()
		pass.colorAttachments[0].texture = target
		pass.colorAttachments[0].loadAction = .clear
		pass.colorAttachments[0].storeAction = .store
		guard let encoder = commands.makeRenderCommandEncoder(descriptor: pass) else { return nil }
		encoder.setRenderPipelineState(pipeline)
		uniforms.bytes.withUnsafeBytes { encoder.setFragmentBytes($0.baseAddress!, length: $0.count, index: 0) }
		encoder.setFragmentTexture(body?.texture ?? noVolume, index: 0)
		encoder.setFragmentTexture(sockets, index: 1)
		encoder.setFragmentSamplerState(sampler, index: 0)
		encoder.setFragmentSamplerState(sampler, index: 1)
		encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
		encoder.endEncoding()
		commands.commit()
		commands.waitUntilCompleted()

		return Self.image(target)
	}

	/// A rendered, premultiplied RGBA target as an image.
	static func image(_ target: any MTLTexture) -> CGImage? {
		let pixels = target.width
		var data = Data(count: pixels * pixels * 4)
		data.withUnsafeMutableBytes { bytes in
			target.getBytes(
				bytes.baseAddress!, bytesPerRow: pixels * 4, from: MTLRegionMake2D(0, 0, pixels, pixels),
				mipmapLevel: 0)
		}
		guard let provider = CGDataProvider(data: data as CFData),
			let space = CGColorSpace(name: CGColorSpace.sRGB)
		else { return nil }
		return CGImage(
			width: pixels, height: pixels, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: pixels * 4,
			space: space, bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
			provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent)
	}
}
