import CoreGraphics
import Foundation
import JavaScriptCore

/// What the engine takes for one mascot, as `mascot-native-entry.ts` reads it.
struct MascotEngineOptions: Encodable, Equatable {
	var shape: String
	var color: String
	var eyeColor: String
	var state: String
	var mood: String
	var depth: Int
	var still: Bool
}

/// One frame from the engine: the view the body is shaded from, its eyes, and what is drawn around it.
struct MascotFrameData: Decodable {
	struct Mark: Decodable {
		let cx, cy, w, h, span, exposure, pad: Double
		let pill: [Double]?
		let polys: [[[Double]]]?
		let stroke: Double?
	}

	struct Box: Decodable {
		let x, y, w, h: Double
	}

	struct Gradient: Decodable {
		let x1, y1, x2, y2: Double
		let stops: [String]
	}

	struct Item: Decodable {
		let kind: String
		let matrix: [Double]
		let scale: Double?
		let polys: [[[Double]]]?
		let color: String?
		let evenOdd: Bool?
		let round: Box?
		let gradient: Gradient?
	}

	let color: String
	let ink: String
	let view: [Float]
	let regions: [Float]
	let sizes: [Float]
	/// A socket to make anew, or nil while the eye keeps its contour.
	let tiles: [Mark?]
	let items: [Item]
}

/// The body as a 3D distance field, and where it sits.
struct MascotVolume {
	let data: Data
	let width, height, depth: Int
	let boxMin, boxSpan: [Float]
	let voxelStep: [Float]
	let centre: [Double]
	let radius, halfDepth, bottomY: Double
}

/// A fluffy shape on the way to the GPU: its mesh, its strands and how much of them to draw.
struct MascotCoat {
	let vertices, indices, roots: Data
	/// Index ranges of the solid body and of the shells.
	let body, shell: [Int]
	let shells, drawnShells, strands: Int
	let strandWidth: Double
	let centre, extent: [Double]
	let radius: Double
}

/// Moodbots' engine (`mascot-engine.js`) in a JavaScriptCore context. Use it on `MascotQueue` only: the first
/// frame of a shape bakes its volume, which takes a good part of a second.
final class MascotEngine {
	private let context: JSContext
	private let api: JSValue

	init?() {
		guard let url = Bundle.main.url(forResource: "mascot-engine", withExtension: "js"),
			let source = try? String(contentsOf: url, encoding: .utf8), let context = JSContext()
		else { return nil }
		context.evaluateScript(source, withSourceURL: url)
		guard let api = context.objectForKeyedSubscript("HareMascot"), api.isObject else { return nil }
		self.context = context
		self.api = api
	}

	func configure(id: Int, _ options: MascotEngineOptions) -> Int? {
		guard let json = try? String(data: JSONEncoder().encode(options), encoding: .utf8) else { return nil }
		return api.invokeMethod("configure", withArguments: [id, json]).map { Int($0.toInt32()) }
	}

	func destroy(id: Int) {
		api.invokeMethod("destroy", withArguments: [id])
	}

	func frame(id: Int, milliseconds: Double) -> MascotFrameData? {
		guard let json = api.invokeMethod("frame", withArguments: [id, milliseconds])?.toString() else { return nil }
		return try? JSONDecoder().decode(MascotFrameData.self, from: Data(json.utf8))
	}

	private func bytes(_ array: JSValue) -> Data? {
		let ref = context.jsGlobalContextRef
		guard let object = JSValueToObject(ref, array.jsValueRef, nil),
			let pointer = JSObjectGetTypedArrayBytesPtr(ref, object, nil)
		else { return nil }
		let offset = JSObjectGetTypedArrayByteOffset(ref, object, nil)
		return Data(bytes: pointer + offset, count: JSObjectGetTypedArrayByteLength(ref, object, nil))
	}

	/// The coat of a mascot's body, or of a mark's capsule, at `scale` pixels per viewBox unit.
	func fur(id: Int, scale: Double) -> MascotCoat? { coat("fur", [id, scale]) }

	func capsuleFur(aspect: Double, scale: Double) -> MascotCoat? { coat("capsuleFur", [aspect, scale]) }

	func dye(_ color: String) -> [UInt8] {
		(api.invokeMethod("dye", withArguments: [color])?.toArray() as? [Int])?.map { UInt8($0) } ?? []
	}

	private func coat(_ method: String, _ arguments: [Any]) -> MascotCoat? {
		guard let value = api.invokeMethod(method, withArguments: arguments), value.isObject,
			let vertices = bytes(value.forProperty("vertices")),
			let indices = bytes(value.forProperty("indices")), let roots = bytes(value.forProperty("roots"))
		else { return nil }
		func numbers(_ key: String) -> [Double] { (value.forProperty(key)?.toArray() as? [Double]) ?? [] }
		func number(_ key: String) -> Double { value.forProperty(key)?.toDouble() ?? 0 }
		return MascotCoat(
			vertices: vertices, indices: indices, roots: roots, body: numbers("body").map { Int($0) },
			shell: numbers("shell").map { Int($0) }, shells: Int(number("shells")),
			drawnShells: Int(number("drawnShells")), strands: Int(number("strands")),
			strandWidth: number("strandWidth"), centre: numbers("centre"), extent: numbers("extent"),
			radius: number("radius"))
	}

	func volume(id: Int) -> MascotVolume? {
		guard let value = api.invokeMethod("volume", withArguments: [id]), value.isObject,
			let data = bytes(value.forProperty("data")),
			let size = value.forProperty("size")?.toArray() as? [Int]
		else { return nil }
		func numbers(_ key: String) -> [Double] {
			(value.forProperty(key)?.toArray() as? [Double]) ?? []
		}
		return MascotVolume(
			data: data,
			width: size[0], height: size[1], depth: size[2],
			boxMin: numbers("boxMin").map(Float.init), boxSpan: numbers("boxSpan").map(Float.init),
			voxelStep: numbers("voxelStep").map(Float.init), centre: numbers("centre"),
			radius: value.forProperty("radius")?.toDouble() ?? 0,
			halfDepth: value.forProperty("halfDepth")?.toDouble() ?? 0,
			bottomY: value.forProperty("bottomY")?.toDouble() ?? 0)
	}
}
