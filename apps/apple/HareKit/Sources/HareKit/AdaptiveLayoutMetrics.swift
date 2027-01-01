import Foundation

/// The width class reported by the container a view is laid out in. Mirrors SwiftUI's
/// `UserInterfaceSizeClass` so adaptive layout math can live in HareKit and be tested without SwiftUI.
public enum AdaptiveWidthClass: Hashable, Sendable {
	case compact
	case regular
	case unspecified
}

/// Layout measures for a view, derived from the width SwiftUI proposes to it and its width class, never from
/// a device model, orientation or global screen size.
///
/// Screens use the same values on compact iPhone and wide or foldable displays:
/// - `contentWidth` caps long reads, lists and forms at a readable measure.
/// - `columnCount` and `columnWidth` drive a row-major adaptive grid that reflows to two columns when the
///   proposal has room, while compact width and accessibility Dynamic Type stay in one column.
/// - `usesSplitLayout` says when two peer regions (such as controls beside a transcript) fit side by side.
public struct AdaptiveLayoutMetrics: Equatable, Sendable {
	public static let defaultReadableWidth: CGFloat = 700
	public static let defaultMinimumColumnWidth: CGFloat = 260
	public static let defaultSpacing: CGFloat = 12
	public static let defaultMaximumColumns = 2
	public static let defaultMinimumSplitWidth: CGFloat = 680

	/// The proposed width, clamped to a finite non-negative number. `nil` when the proposal is unbounded or
	/// invalid, so callers fall back to the width class instead of drawing NaN frames.
	public let width: CGFloat?
	public let widthClass: AdaptiveWidthClass
	public let isAccessibilitySize: Bool
	/// The longest line or form measure to use on wide displays.
	public let readableWidth: CGFloat
	/// `width` capped at `readableWidth`; `readableWidth` itself when the width is unbounded.
	public let contentWidth: CGFloat
	public let columnCount: Int
	public let columnWidth: CGFloat
	public let spacing: CGFloat
	/// Whether two peer regions fit side by side. Falls back to the width class before any width is measured.
	public let usesSplitLayout: Bool

	/// The horizontal safe-area padding that keeps a `List` or `Form`'s content in the readable measure while
	/// the list, and its background, fill `width`. The platform's own row margins apply inside it, so rows are
	/// as wide as in a list framed to the readable width. Zero when `width` is not wider than that.
	public static func readablePadding(forWidth width: CGFloat) -> CGFloat {
		guard width.isFinite else { return 0 }
		return max(0, (width - defaultReadableWidth) / 2)
	}

	/// Convenience spelling for `makeLayoutMetrics`.
	public static func make(
		width: CGFloat?,
		widthClass: AdaptiveWidthClass = .unspecified,
		isAccessibilitySize: Bool = false,
		readableWidth: CGFloat = AdaptiveLayoutMetrics.defaultReadableWidth,
		minimumColumnWidth: CGFloat = AdaptiveLayoutMetrics.defaultMinimumColumnWidth,
		maximumColumns: Int = AdaptiveLayoutMetrics.defaultMaximumColumns,
		spacing: CGFloat = AdaptiveLayoutMetrics.defaultSpacing,
		minimumSplitWidth: CGFloat = AdaptiveLayoutMetrics.defaultMinimumSplitWidth
	) -> AdaptiveLayoutMetrics {
		makeLayoutMetrics(
			width: width,
			widthClass: widthClass,
			isAccessibilitySize: isAccessibilitySize,
			readableWidth: readableWidth,
			minimumColumnWidth: minimumColumnWidth,
			maximumColumns: maximumColumns,
			spacing: spacing,
			minimumSplitWidth: minimumSplitWidth
		)
	}
}

/// Computes adaptive layout measures for the width proposed to a view. Options are sanitized: non-finite,
/// negative or nonsensical values fall back to the defaults so a bad proposal cannot produce NaN frames.
public func makeLayoutMetrics(
	width: CGFloat?,
	widthClass: AdaptiveWidthClass = .unspecified,
	isAccessibilitySize: Bool = false,
	readableWidth: CGFloat = AdaptiveLayoutMetrics.defaultReadableWidth,
	minimumColumnWidth: CGFloat = AdaptiveLayoutMetrics.defaultMinimumColumnWidth,
	maximumColumns: Int = AdaptiveLayoutMetrics.defaultMaximumColumns,
	spacing: CGFloat = AdaptiveLayoutMetrics.defaultSpacing,
	minimumSplitWidth: CGFloat = AdaptiveLayoutMetrics.defaultMinimumSplitWidth
) -> AdaptiveLayoutMetrics {
	let cleanWidth = width.flatMap { $0.isFinite && $0 >= 0 ? $0 : nil }
	let limit = readableWidth.isFinite && readableWidth > 0
		? readableWidth : AdaptiveLayoutMetrics.defaultReadableWidth
	let minimumColumn = minimumColumnWidth.isFinite && minimumColumnWidth > 0
		? minimumColumnWidth : AdaptiveLayoutMetrics.defaultMinimumColumnWidth
	let gap = spacing.isFinite && spacing >= 0 ? spacing : AdaptiveLayoutMetrics.defaultSpacing
	let columnsLimit = max(1, maximumColumns)
	let splitMinimum = minimumSplitWidth.isFinite && minimumSplitWidth > 0
		? minimumSplitWidth : AdaptiveLayoutMetrics.defaultMinimumSplitWidth

	let contentWidth = cleanWidth.map { min($0, limit) } ?? limit
	let columns: Int
	if isAccessibilitySize || widthClass == .compact {
		columns = 1
	} else {
		let gridWidth = cleanWidth.map { min($0, limit) } ?? 0
		let ratio = ((gridWidth + gap) / (minimumColumn + gap)).rounded(.down)
		let fitting = ratio >= CGFloat(columnsLimit) ? columnsLimit : max(0, Int(ratio))
		columns = max(1, min(columnsLimit, fitting))
	}
	let columnWidth = columns > 1
		? (contentWidth - gap * CGFloat(columns - 1)) / CGFloat(columns)
		: contentWidth
	let usesSplitLayout: Bool
	if widthClass == .compact {
		usesSplitLayout = false
	} else if let cleanWidth {
		usesSplitLayout = cleanWidth >= splitMinimum
	} else {
		usesSplitLayout = widthClass == .regular
	}
	return AdaptiveLayoutMetrics(
		width: cleanWidth,
		widthClass: widthClass,
		isAccessibilitySize: isAccessibilitySize,
		readableWidth: limit,
		contentWidth: max(0, contentWidth),
		columnCount: columns,
		columnWidth: max(0, columnWidth),
		spacing: gap,
		usesSplitLayout: usesSplitLayout
	)
}
