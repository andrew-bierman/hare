import SwiftUI
import Testing
@testable import HareUI

@Suite("HareUI design system")
struct HareUITests {
	@Test func spacingScaleFollowsExpectedProgression() {
		#expect(HareSpacing.xs == 4)
		#expect(HareSpacing.sm == 8)
		#expect(HareSpacing.md == 12)
		#expect(HareSpacing.lg == 16)
		#expect(HareSpacing.xl == 24)
		#expect(HareRadius.sm < HareRadius.md)
		#expect(HareRadius.md < HareRadius.lg)
		#expect(HareRadius.lg < HareRadius.xl)
	}

	@Test func reduceMotionDisablesAnimation() {
		#expect(HareMotion.animation(HareMotion.standard, reduceMotion: true) == nil)
		#expect(HareMotion.animation(HareMotion.standard, reduceMotion: false) != nil)
	}

	@Test func badgeTonesExposeDistinctSemanticColors() {
		#expect(HareBadgeTone.neutral.foregroundColor == HareColors.secondaryLabel)
		#expect(HareBadgeTone.success.foregroundColor == HareColors.success)
		#expect(HareBadgeTone.warning.foregroundColor == HareColors.warning)
		#expect(HareBadgeTone.error.foregroundColor == HareColors.error)
		#expect(HareBadgeTone.info.foregroundColor == HareColors.info)
	}

	@Test func hapticKindsMapToExpectedSensoryFeedback() {
		#expect(HareHapticKind.success.sensoryFeedback == .success)
		#expect(HareHapticKind.warning.sensoryFeedback == .warning)
		#expect(HareHapticKind.error.sensoryFeedback == .error)
		#expect(HareHapticKind.impact.sensoryFeedback == .impact(weight: .light))
		#expect(HareHapticKind.selection.sensoryFeedback == .selection)
	}

	@MainActor
	@Test func coreComponentsInstantiateCleanly() {
		_ = HareBadge("Active", systemImage: "checkmark", tone: .success)
		_ = HareListRow(title: "Row", subtitle: "Detail")
		_ = HareSkeletonPlaceholder(isLoading: true) { Text("Placeholder") }
		_ = HareInlineErrorView("Failed to load", onRetry: {})
		_ = HareShimmer("Thinking…")
		_ = HareDismissButton {}
		_ = HareRefreshButton {}
		_ = HareMinimizeButton {}
		_ = Text("Haptic").hareSensoryFeedback(.success, trigger: 0)
		_ = Text("Conditional Haptic").hareSensoryFeedback(.error, trigger: Optional("err")) { _, new in new != nil }
	}

	@MainActor
	@Test func badgeAndShimmerEqualityCompareRenderedInputs() {
		#expect(HareBadge("Active", systemImage: "checkmark", tone: .success) == HareBadge("Active", systemImage: "checkmark", tone: .success))
		#expect(HareBadge("Active", tone: .success) != HareBadge("Paused", tone: .success))
		#expect(HareBadge("Active", tone: .success) != HareBadge("Active", tone: .warning))
		#expect(HareShimmer("Thinking…") == HareShimmer("Thinking…"))
		#expect(HareShimmer("Thinking…") != HareShimmer("Working…"))
	}
}
