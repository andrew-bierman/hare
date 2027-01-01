import Foundation
import Testing

@testable import HareKit

struct AdaptiveLayoutMetricsTests {
	@Test func compactWidthStaysSingleColumnAndNeverSplits() {
		let metrics = makeLayoutMetrics(width: 900, widthClass: .compact)
		#expect(metrics.columnCount == 1)
		#expect(metrics.columnWidth == 700)
		#expect(metrics.usesSplitLayout == false)
		#expect(metrics.contentWidth == 700)

		let phone = AdaptiveLayoutMetrics.make(width: 393, widthClass: .compact)
		#expect(phone.columnCount == 1)
		#expect(phone.contentWidth == 393)
		#expect(phone.columnWidth == 393)
		#expect(phone.usesSplitLayout == false)
	}

	@Test func regularWidthCapsReadableMeasureAndReflowsTwoColumns() {
		let metrics = makeLayoutMetrics(width: 900, widthClass: .regular)
		#expect(metrics.contentWidth == 700)
		#expect(metrics.columnCount == 2)
		#expect(metrics.columnWidth == 344)
		#expect(metrics.usesSplitLayout)
		#expect(metrics.spacing == 12)
	}

	@Test func narrowRegularColumnStaysSingleColumnWithoutSplit() {
		let metrics = makeLayoutMetrics(width: 400, widthClass: .regular)
		#expect(metrics.contentWidth == 400)
		#expect(metrics.columnCount == 1)
		#expect(metrics.columnWidth == 400)
		#expect(metrics.usesSplitLayout == false)
	}

	@Test func columnFitCountsTheSpacingBetweenColumns() {
		// Two 260pt columns with one 12pt gutter need 532pt; 531pt is one column, 532pt is two.
		#expect(makeLayoutMetrics(width: 531).columnCount == 1)
		#expect(makeLayoutMetrics(width: 532).columnCount == 2)

		let three = makeLayoutMetrics(
			width: 900, minimumColumnWidth: 200, maximumColumns: 3, spacing: 10)
		#expect(three.columnCount == 3)
		#expect(abs(three.columnWidth - 680.0 / 3.0) < 0.0001)
	}

	@Test func accessibilitySizesStayInOneColumn() {
		let metrics = makeLayoutMetrics(width: 900, widthClass: .regular, isAccessibilitySize: true)
		#expect(metrics.columnCount == 1)
		#expect(metrics.columnWidth == 700)
		#expect(metrics.usesSplitLayout, "Peer regions can still sit side by side at large text sizes")
	}

	@Test func splitUsesMeasuredWidthAndFallsBackToSizeClass() {
		#expect(makeLayoutMetrics(width: 680, widthClass: .regular).usesSplitLayout)
		#expect(makeLayoutMetrics(width: 679, widthClass: .regular).usesSplitLayout == false)
		#expect(makeLayoutMetrics(width: nil, widthClass: .regular).usesSplitLayout)
		#expect(makeLayoutMetrics(width: nil, widthClass: .compact).usesSplitLayout == false)
		#expect(makeLayoutMetrics(width: nil, widthClass: .unspecified).usesSplitLayout == false)
	}

	@Test func unmeasuredWidthStaysSingleColumnWithReadableMeasure() {
		let metrics = makeLayoutMetrics(width: nil, widthClass: .regular)
		#expect(metrics.width == nil)
		#expect(metrics.contentWidth == 700)
		#expect(metrics.columnCount == 1)
		#expect(metrics.columnWidth == 700)
	}

	@Test func invalidWidthsAndOptionsFallBackToSafeDefaults() {
		for width in [CGFloat.nan, .infinity, -.infinity, -10] {
			let metrics = makeLayoutMetrics(width: width, widthClass: .regular)
			#expect(metrics.width == nil)
			#expect(metrics.contentWidth == 700)
			#expect(metrics.columnCount == 1)
		}
		let sanitized = makeLayoutMetrics(
			width: 800, readableWidth: .nan, minimumColumnWidth: 0, maximumColumns: 0, spacing: -4,
			minimumSplitWidth: .infinity)
		#expect(sanitized.readableWidth == 700)
		#expect(sanitized.spacing == 12)
		#expect(sanitized.columnCount == 1)
		#expect(sanitized.usesSplitLayout)
		#expect(sanitized.columnWidth >= 0)
	}

	@Test func narrowRegularWidthCapsContentWidthToProposedWidth() {
		let metrics = makeLayoutMetrics(width: 520, widthClass: .regular, isAccessibilitySize: true)
		#expect(metrics.contentWidth == 520)
		#expect(metrics.columnCount == 1)
		#expect(metrics.columnWidth == 520)
		#expect(metrics.usesSplitLayout == false)
	}

	@Test func readablePaddingCentresRowsOnlyOnWideLists() {
		// iPhone, and anything up to the readable width plus the system's margins, keeps the system layout.
		for width: CGFloat in [0, 375, 440, 700, 740, .infinity, .nan] {
			#expect(AdaptiveLayoutMetrics.readablePadding(forWidth: width) == 0)
		}
		#expect(AdaptiveLayoutMetrics.readablePadding(forWidth: 900) == 80)
		#expect(AdaptiveLayoutMetrics.readablePadding(forWidth: 1376) == 318)
	}
}
