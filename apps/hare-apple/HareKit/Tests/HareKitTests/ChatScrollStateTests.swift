import HareKit
import Testing

@Suite("ChatScrollPolicy")
struct ChatScrollStateTests {
	@Test("Initial cached thread and multi-pass LazyVStack height growth keep pinning to bottom")
	func initialOpenAndLazyHeightGrowthSettleAtBottom() {
		var policy = ChatScrollPolicy()

		// Initial mount with cached messages triggers scroll to bottom.
		let initialScroll = policy.latestMessageChanged(previousID: nil, newID: "msg-24", isUserMessage: false)
		#expect(initialScroll)
		#expect(policy.following)
		#expect(!policy.shouldAutoLoadOlder)

		// First geometry read lands halfway because LazyVStack only estimated offscreen rows.
		let estimated = ChatScrollMetrics(contentHeight: 2400, visibleMaxY: 1600, visibleHeight: 700)
		let scrollOnInitialGeometry = policy.geometryChanged(from: estimated, to: estimated, hasMessages: true)
		#expect(scrollOnInitialGeometry)
		#expect(policy.following)
		#expect(!policy.shouldAutoLoadOlder)

		// LazyVStack realizes markdown/code rows and expands content height twice before settling.
		let expanded1 = ChatScrollMetrics(contentHeight: 3900, visibleMaxY: 2400, visibleHeight: 700)
		let scrollAfterExpand1 = policy.geometryChanged(from: estimated, to: expanded1, hasMessages: true)
		#expect(scrollAfterExpand1)
		#expect(policy.following)

		let expanded2 = ChatScrollMetrics(contentHeight: 5100, visibleMaxY: 3900, visibleHeight: 700)
		let scrollAfterExpand2 = policy.geometryChanged(from: expanded1, to: expanded2, hasMessages: true)
		#expect(scrollAfterExpand2)

		// Once at the true bottom, auto-scroll stops firing and isNearBottom is restored.
		let settled = ChatScrollMetrics(contentHeight: 5100, visibleMaxY: 5100, visibleHeight: 700)
		let scrollWhenSettled = policy.geometryChanged(from: expanded2, to: settled, hasMessages: true)
		#expect(!scrollWhenSettled)
		#expect(policy.isNearBottom)
		#expect(policy.following)
	}

	@Test("User dragging up stops auto-follow, enables scroll targets and auto-paging, and resists height growth")
	func userDragUpRespectsReaderPosition() {
		var policy = ChatScrollPolicy()
		let bottom = ChatScrollMetrics(contentHeight: 5000, visibleMaxY: 5000, visibleHeight: 700)
		_ = policy.geometryChanged(from: bottom, to: bottom, hasMessages: true)

		// User starts dragging up while still inside the 80pt bottom zone: must not flip following back on.
		policy.scrollPhaseChanged(isUserDragging: true)
		#expect(!policy.following)
		let draggedSlightly = ChatScrollMetrics(contentHeight: 5020, visibleMaxY: 4960, visibleHeight: 700)
		let scrollWhileDragging = policy.geometryChanged(from: bottom, to: draggedSlightly, hasMessages: true)
		#expect(!scrollWhileDragging)
		#expect(!policy.following)

		// User scrolls further up out of the bottom zone and lifts finger.
		let midThread = ChatScrollMetrics(contentHeight: 5020, visibleMaxY: 2500, visibleHeight: 700)
		let scrollMidThread = policy.geometryChanged(from: draggedSlightly, to: midThread, hasMessages: true)
		#expect(!scrollMidThread)
		policy.scrollPhaseChanged(isUserDragging: false)
		#expect(!policy.following)
		#expect(!policy.isNearBottom)
		#expect(policy.scrollTargetsEnabled)
		#expect(policy.shouldAutoLoadOlder)

		// Prepending older messages grows contentHeight: must NOT pull the reader back to bottom.
		let afterPrepend = ChatScrollMetrics(contentHeight: 7500, visibleMaxY: 4980, visibleHeight: 700)
		let scrollAfterPrepend = policy.geometryChanged(from: midThread, to: afterPrepend, hasMessages: true)
		#expect(!scrollAfterPrepend)
		#expect(!policy.following)
	}

	@Test("Scrolling back to bottom or tapping Jump-to-Bottom resumes auto-follow")
	func returningToBottomResumesFollowing() {
		var policy = ChatScrollPolicy()
		let mid = ChatScrollMetrics(contentHeight: 5000, visibleMaxY: 2000, visibleHeight: 700)
		policy.scrollPhaseChanged(isUserDragging: true)
		_ = policy.geometryChanged(from: mid, to: mid, hasMessages: true)
		policy.scrollPhaseChanged(isUserDragging: false)
		#expect(!policy.following)

		// Decelerating into the bottom zone resumes auto-follow.
		let bottom = ChatScrollMetrics(contentHeight: 5000, visibleMaxY: 4980, visibleHeight: 700)
		let scrollOnReturn = policy.geometryChanged(from: mid, to: bottom, hasMessages: true)
		#expect(!scrollOnReturn)
		#expect(policy.following)
		#expect(policy.isNearBottom)

		// Releasing a drag directly at the bottom also resumes auto-follow.
		policy.scrollPhaseChanged(isUserDragging: true)
		#expect(!policy.following)
		policy.scrollPhaseChanged(isUserDragging: false)
		#expect(policy.following)

		// Explicit jump button resumes auto-follow from mid-thread.
		policy.scrollPhaseChanged(isUserDragging: true)
		_ = policy.geometryChanged(from: bottom, to: mid, hasMessages: true)
		policy.scrollPhaseChanged(isUserDragging: false)
		policy.jumpToBottom()
		#expect(policy.following)
	}

	@Test("Short thread keeps scrollTargetLayout disabled even after a drag (iPad regression guard)")
	func shortThreadKeepsScrollTargetsOff() {
		var policy = ChatScrollPolicy()
		let short = ChatScrollMetrics(contentHeight: 220, visibleMaxY: 700, visibleHeight: 700)
		let scrollShort = policy.geometryChanged(from: short, to: short, hasMessages: true)
		#expect(!scrollShort)
		#expect(policy.isNearBottom)
		#expect(!policy.scrollTargetsEnabled)

		policy.scrollPhaseChanged(isUserDragging: true)
		#expect(!policy.scrollTargetsEnabled)
		policy.scrollPhaseChanged(isUserDragging: false)
		#expect(!policy.scrollTargetsEnabled)
	}

	@Test("Viewport shrink while following at bottom re-pins to bottom")
	func viewportShrinkKeepsBottomVisible() {
		var policy = ChatScrollPolicy()
		let full = ChatScrollMetrics(contentHeight: 2400, visibleMaxY: 2400, visibleHeight: 700)
		_ = policy.geometryChanged(from: full, to: full, hasMessages: true)

		// Keyboard opens: contentHeight unchanged, visibleMaxY shrinks by 300pt.
		let keyboardOpen = ChatScrollMetrics(contentHeight: 2400, visibleMaxY: 2100, visibleHeight: 400)
		let scrollOnShrink = policy.geometryChanged(from: full, to: keyboardOpen, hasMessages: true)
		#expect(scrollOnShrink)
	}
}
