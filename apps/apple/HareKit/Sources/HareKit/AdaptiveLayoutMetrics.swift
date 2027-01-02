import Foundation

/// The readable measure for long lists, forms and text on wide displays. Follows the width SwiftUI proposes, never
/// a device model, orientation or screen size.
public enum AdaptiveLayoutMetrics {
	public static let defaultReadableWidth: CGFloat = 700

	/// The horizontal safe-area padding that keeps a `List` or `Form`'s content in the readable measure while
	/// the list, and its background, fill `width`. The platform's own row margins apply inside it. Zero when `width` is not wider than that.
	public static func readablePadding(forWidth width: CGFloat) -> CGFloat {
		guard width.isFinite else { return 0 }
		return max(0, (width - defaultReadableWidth) / 2)
	}
}
