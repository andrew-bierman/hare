// Prints the window number of the largest normal window owned by the given process.
import CoreGraphics

let pid = Int(CommandLine.arguments[1])!
let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
let best = windows
	.filter { $0[kCGWindowOwnerPID as String] as? Int == pid && $0[kCGWindowLayer as String] as? Int == 0 }
	.max { area($0) < area($1) }
guard let number = best?[kCGWindowNumber as String] as? Int else { fatalError("no window for pid \(pid)") }
print(number)

func area(_ window: [String: Any]) -> Double {
	let bounds = window[kCGWindowBounds as String] as? [String: Double] ?? [:]
	return (bounds["Width"] ?? 0) * (bounds["Height"] ?? 0)
}
