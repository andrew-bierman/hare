// Places a window capture under a headline on an opaque 1440x900 canvas, a Mac App Store size.
import AppKit

let args = CommandLine.arguments
let (input, output, title, dark) = (args[1], args[2], args[3], args[4] == "dark")
guard let window = NSImage(contentsOfFile: input)?.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
	fatalError("cannot read \(input)")
}
let (width, height, headline, margin) = (1440, 900, 80.0, 20.0)
let context = CGContext(
	data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
	space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
context.interpolationQuality = .high
context.setFillColor(CGColor(srgbRed: 0.07, green: 0.11, blue: 0.18, alpha: 1))
context.fill(CGRect(x: 0, y: 0, width: width, height: height))

let scale = min(
	1, (Double(width) - 2 * margin) / Double(window.width),
	(Double(height) - headline - margin) / Double(window.height))
let size = CGSize(width: Double(window.width) * scale, height: Double(window.height) * scale)
context.draw(window, in: CGRect(
	x: (Double(width) - size.width) / 2, y: (Double(height) - headline - size.height) / 2,
	width: size.width, height: size.height))

NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
let text = NSAttributedString(string: title, attributes: [
	.font: NSFont.systemFont(ofSize: 36, weight: .bold), .foregroundColor: NSColor.white,
])
text.draw(at: NSPoint(x: (Double(width) - text.size().width) / 2, y: Double(height) - headline + 18))

let png = NSBitmapImageRep(cgImage: context.makeImage()!).representation(using: .png, properties: [:])!
try png.write(to: URL(fileURLWithPath: output))
print("\(output): window \(window.width)x\(window.height), scale \(scale)")
