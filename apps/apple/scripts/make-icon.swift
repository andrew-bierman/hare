// Renders the app icon: white `hare.fill` SF Symbol on orange.
// usage: swift scripts/make-icon.swift OUT_DIR   (writes icon-ios.png and icon-mac-1024.png)
import AppKit
import CoreGraphics

let out = URL(fileURLWithPath: CommandLine.arguments[1])
let orange = NSColor(srgbRed: 1.0, green: 0.42, blue: 0.0, alpha: 1)

func render(_ name: String, inset: CGFloat, radius: CGFloat, opaque: Bool) {
	let size = 1024
	let ctx = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0,
		space: CGColorSpace(name: CGColorSpace.sRGB)!,
		bitmapInfo: (opaque ? CGImageAlphaInfo.noneSkipLast : .premultipliedLast).rawValue)!
	NSGraphicsContext.saveGraphicsState()
	NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: false)
	let tile = NSRect(x: inset, y: inset, width: CGFloat(size) - 2 * inset, height: CGFloat(size) - 2 * inset)
	if opaque { orange.setFill(); NSRect(x: 0, y: 0, width: size, height: size).fill() } else {
		NSColor.clear.setFill(); NSRect(x: 0, y: 0, width: size, height: size).fill()
		orange.setFill(); NSBezierPath(roundedRect: tile, xRadius: radius, yRadius: radius).fill()
	}
	let config = NSImage.SymbolConfiguration(pointSize: tile.width * 0.5, weight: .semibold)
		.applying(.init(paletteColors: [.white]))
	let symbol = NSImage(systemSymbolName: "hare.fill", accessibilityDescription: nil)!.withSymbolConfiguration(config)!
	let s = symbol.size
	symbol.draw(in: NSRect(x: tile.midX - s.width / 2, y: tile.midY - s.height / 2, width: s.width, height: s.height))
	NSGraphicsContext.restoreGraphicsState()
	let png = NSBitmapImageRep(cgImage: ctx.makeImage()!).representation(using: .png, properties: [:])!
	try! png.write(to: out.appendingPathComponent(name))
}

render("icon-ios.png", inset: 0, radius: 0, opaque: true)
// macOS icons carry their own shape: a 824pt rounded tile centred in a 1024 canvas.
render("icon-mac-1024.png", inset: 100, radius: 185, opaque: false)
