import Foundation
import Testing

@testable import HareKit

struct AdaptiveLayoutMetricsTests {
	@Test func readablePaddingCentresRowsOnlyOnWideLists() {
		// iPhone, and anything up to the readable width, keeps the system layout.
		for width: CGFloat in [0, 375, 440, 700, .infinity, .nan] {
			#expect(AdaptiveLayoutMetrics.readablePadding(forWidth: width) == 0)
		}
		#expect(AdaptiveLayoutMetrics.readablePadding(forWidth: 900) == 100)
		#expect(AdaptiveLayoutMetrics.readablePadding(forWidth: 1376) == 338)
	}
}
