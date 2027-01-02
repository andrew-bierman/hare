import HareKit
import Observation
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
		#expect(!policy.isBelowBottom)
		#expect(policy.following)
	}

	@Test("Flicking up from the bottom stays unpinned across deceleration and idle")
	func flickUpFromBottomDoesNotSnapBackDuringDeceleration() {
		var policy = ChatScrollPolicy()
		let bottom = ChatScrollMetrics(contentHeight: 5000, visibleMaxY: 5000, visibleHeight: 700)
		_ = policy.geometryChanged(from: bottom, to: bottom, hasMessages: true)
		#expect(policy.following)

		// tracking -> interacting: finger lifts while still inside the 80pt bottom threshold.
		policy.scrollPhaseChanged(isUserScrolling: true)
		#expect(!policy.following)
		let liftOff = ChatScrollMetrics(contentHeight: 5000, visibleMaxY: 4965, visibleHeight: 700)
		let scrollAtLiftOff = policy.geometryChanged(from: bottom, to: liftOff, hasMessages: true)
		#expect(!scrollAtLiftOff)
		#expect(!policy.following)

		// decelerating: must keep isUserScrolling true and NEVER re-engage following mid-flick.
		policy.scrollPhaseChanged(isUserScrolling: true)
		#expect(!policy.following)
		let coastingNearBottom = ChatScrollMetrics(contentHeight: 5000, visibleMaxY: 4930, visibleHeight: 700)
		let scrollWhileCoastingNear = policy.geometryChanged(
			from: liftOff, to: coastingNearBottom, hasMessages: true)
		#expect(!scrollWhileCoastingNear)
		#expect(!policy.following)

		let coastingUp = ChatScrollMetrics(contentHeight: 5000, visibleMaxY: 3600, visibleHeight: 700)
		let scrollWhileCoastingUp = policy.geometryChanged(
			from: coastingNearBottom, to: coastingUp, hasMessages: true)
		#expect(!scrollWhileCoastingUp)
		#expect(!policy.following)

		// idle: thread remains scrolled up with Jump-to-Bottom & auto-paging enabled.
		policy.scrollPhaseChanged(isUserScrolling: false)
		#expect(!policy.following)
		#expect(!policy.isNearBottom)
		#expect(policy.scrollTargetsEnabled)
		#expect(policy.shouldAutoLoadOlder)
	}

	@Test("Short upward scroll off the bottom (0 -> 20pt) does not re-pin on idle")
	func shortUpwardScrollDoesNotRepinOnIdle() {
		var policy = ChatScrollPolicy()
		let bottom = ChatScrollMetrics(contentHeight: 5000, visibleMaxY: 5000, visibleHeight: 700)
		_ = policy.geometryChanged(from: bottom, to: bottom, hasMessages: true)

		policy.scrollPhaseChanged(isUserScrolling: true)
		let nudgedUp = ChatScrollMetrics(contentHeight: 5000, visibleMaxY: 4980, visibleHeight: 700)
		let scrollDuringNudge = policy.geometryChanged(from: bottom, to: nudgedUp, hasMessages: true)
		#expect(!scrollDuringNudge)

		// Lifting cleanly to idle 20pt off bottom must NOT re-enable following or snap back.
		policy.scrollPhaseChanged(isUserScrolling: false)
		#expect(!policy.following)

		// Even if geometry reports another tiny upward step while idle, never yank back.
		let slightlyHigher = ChatScrollMetrics(contentHeight: 5000, visibleMaxY: 4972, visibleHeight: 700)
		let scrollAfterIdle = policy.geometryChanged(from: nudgedUp, to: slightlyHigher, hasMessages: true)
		#expect(!scrollAfterIdle)
		#expect(!policy.following)
	}

	@Test("User dragging up stops auto-follow, enables scroll targets and auto-paging, and resists height growth")
	func userDragUpRespectsReaderPosition() {
		var policy = ChatScrollPolicy()
		let bottom = ChatScrollMetrics(contentHeight: 5000, visibleMaxY: 5000, visibleHeight: 700)
		_ = policy.geometryChanged(from: bottom, to: bottom, hasMessages: true)

		// User starts dragging up while still inside the 80pt bottom zone: must not flip following back on.
		policy.scrollPhaseChanged(isUserScrolling: true)
		#expect(!policy.following)
		let draggedSlightly = ChatScrollMetrics(contentHeight: 5020, visibleMaxY: 4960, visibleHeight: 700)
		let scrollWhileDragging = policy.geometryChanged(from: bottom, to: draggedSlightly, hasMessages: true)
		#expect(!scrollWhileDragging)
		#expect(!policy.following)

		// User scrolls further up out of the bottom zone and lifts finger.
		let midThread = ChatScrollMetrics(contentHeight: 5020, visibleMaxY: 2500, visibleHeight: 700)
		let scrollMidThread = policy.geometryChanged(from: draggedSlightly, to: midThread, hasMessages: true)
		#expect(!scrollMidThread)
		policy.scrollPhaseChanged(isUserScrolling: false)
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

	@Test("Every time the reader reaches the top, one load of earlier messages starts")
	func reachingTheTopLoadsEarlierMessagesEveryTime() {
		var policy = ChatScrollPolicy()
		/// Moves the thread and says whether a load starts.
		var last = ChatScrollMetrics(contentHeight: 5000, visibleMaxY: 5000, visibleHeight: 700)
		func move(top: Double, height: Double, canLoad: Bool = true) -> Bool {
			let next = ChatScrollMetrics(contentHeight: height, visibleMaxY: top + 700, visibleHeight: 700)
			defer { last = next }
			_ = policy.geometryChanged(from: last, to: next, hasMessages: true)
			return policy.reachedTop(from: last, to: next, canLoad: canLoad)
		}
		policy.scrollPhaseChanged(isUserScrolling: true)
		var height = 5000.0
		for _ in 1...4 {
			#expect(!move(top: 800, height: height))
			// A jump straight to the top counts as well.
			#expect(move(top: 0, height: height))
			#expect(!move(top: -60, height: height), "Pulling past the top doesn't start another load")
			#expect(!move(top: 10, height: height))
			// The messages appear above, and the one being read stays where it is.
			height += 4000
			#expect(!move(top: 4010, height: height))
		}

		// At the top while a load can't start yet: it starts with the next movement after.
		#expect(!move(top: 0, height: height, canLoad: false))
		#expect(move(top: 8, height: height))
	}

	@Test("A thread that opens at the top of a short conversation loads nothing by itself")
	func aShortThreadLoadsNothingByItself() {
		var policy = ChatScrollPolicy()
		let short = ChatScrollMetrics(contentHeight: 220, visibleMaxY: 700, visibleHeight: 700)
		_ = policy.geometryChanged(from: short, to: short, hasMessages: true)
		let loads = policy.reachedTop(from: short, to: short, canLoad: true)
		#expect(!loads)
	}

	@Test("Scrolling back down to bottom, tapping Jump-to-Bottom, or sending a message resumes auto-follow")
	func returningToBottomResumesFollowing() {
		var policy = ChatScrollPolicy()
		let bottom = ChatScrollMetrics(contentHeight: 5000, visibleMaxY: 5000, visibleHeight: 700)
		_ = policy.geometryChanged(from: bottom, to: bottom, hasMessages: true)

		let mid = ChatScrollMetrics(contentHeight: 5000, visibleMaxY: 2000, visibleHeight: 700)
		policy.scrollPhaseChanged(isUserScrolling: true)
		_ = policy.geometryChanged(from: bottom, to: mid, hasMessages: true)
		policy.scrollPhaseChanged(isUserScrolling: false)
		#expect(!policy.following)

		// Scrolling downward back to the bottom resting zone (< 24pt) and coming to rest resumes following.
		policy.scrollPhaseChanged(isUserScrolling: true)
		let nearRest = ChatScrollMetrics(contentHeight: 5000, visibleMaxY: 4984, visibleHeight: 700)
		let scrollDuringReturn = policy.geometryChanged(from: mid, to: nearRest, hasMessages: true)
		#expect(!scrollDuringReturn)
		#expect(!policy.following)
		policy.scrollPhaseChanged(isUserScrolling: false)
		#expect(policy.following)
		#expect(policy.isNearBottom)

		// Releasing a drag directly flush at the bottom also keeps auto-follow active.
		_ = policy.geometryChanged(from: nearRest, to: bottom, hasMessages: true)
		policy.scrollPhaseChanged(isUserScrolling: true)
		#expect(!policy.following)
		policy.scrollPhaseChanged(isUserScrolling: false)
		#expect(policy.following)

		// Explicit jump button resumes auto-follow from mid-thread.
		policy.scrollPhaseChanged(isUserScrolling: true)
		_ = policy.geometryChanged(from: bottom, to: mid, hasMessages: true)
		policy.scrollPhaseChanged(isUserScrolling: false)
		policy.jumpToBottom()
		#expect(policy.following)

		// Sending a new user message while scrolled up resumes auto-follow; incoming agent messages do not.
		policy.scrollPhaseChanged(isUserScrolling: true)
		_ = policy.geometryChanged(from: bottom, to: mid, hasMessages: true)
		policy.scrollPhaseChanged(isUserScrolling: false)
		let scrollOnAgentReply = policy.latestMessageChanged(
			previousID: "msg-1", newID: "msg-2", isUserMessage: false)
		#expect(!scrollOnAgentReply)
		#expect(!policy.following)

		let scrollOnUserSend = policy.latestMessageChanged(
			previousID: "msg-2", newID: "msg-3", isUserMessage: true)
		#expect(scrollOnUserSend)
		#expect(policy.following)
	}

	@Test("Short thread keeps scrollTargetLayout disabled even after a drag (iPad regression guard)")
	func shortThreadKeepsScrollTargetsOff() {
		var policy = ChatScrollPolicy()
		let short = ChatScrollMetrics(contentHeight: 220, visibleMaxY: 700, visibleHeight: 700)
		let scrollShort = policy.geometryChanged(from: short, to: short, hasMessages: true)
		#expect(!scrollShort)
		#expect(policy.isNearBottom)
		#expect(!policy.isBelowBottom)
		#expect(!policy.scrollTargetsEnabled)

		policy.scrollPhaseChanged(isUserScrolling: true)
		#expect(!policy.scrollTargetsEnabled)
		policy.scrollPhaseChanged(isUserScrolling: false)
		#expect(!policy.scrollTargetsEnabled)
	}

	@Test("Viewport shrink while following at bottom re-pins to bottom")
	func viewportShrinkKeepsBottomVisible() {
		var policy = ChatScrollPolicy()
		let full = ChatScrollMetrics(contentHeight: 2400, visibleMaxY: 2400, visibleHeight: 700)
		_ = policy.geometryChanged(from: full, to: full, hasMessages: true)

		// Keyboard opens: contentHeight unchanged, visibleMaxY and visibleHeight shrink by 300pt.
		let keyboardOpen = ChatScrollMetrics(contentHeight: 2400, visibleMaxY: 2100, visibleHeight: 400)
		let scrollOnShrink = policy.geometryChanged(from: full, to: keyboardOpen, hasMessages: true)
		#expect(scrollOnShrink)
	}

	@Test("ChatScrollController ignores 4pt distance-bucket churn and only notifies on UI flag transitions")
	@MainActor
	func controllerOnlyNotifiesOnObservedTransitions() {
		final class Counter: @unchecked Sendable {
			var count = 0
		}
		let controller = ChatScrollController()
		let bottom = ChatScrollMetrics(contentHeight: 5000, visibleMaxY: 5000, visibleHeight: 700)
		_ = controller.geometryChanged(from: bottom, to: bottom, hasMessages: true)
		controller.scrollPhaseChanged(isUserScrolling: true)

		// Track observations across dozens of 4pt distance-bucket updates inside the bottom zone (< 80pt).
		let nearBottomInvalidations = Counter()
		let scrollTargetsInvalidations = Counter()
		withObservationTracking {
			_ = controller.isNearBottom
		} onChange: {
			nearBottomInvalidations.count += 1
		}
		withObservationTracking {
			_ = controller.scrollTargetsEnabled
		} onChange: {
			scrollTargetsInvalidations.count += 1
		}

		var previous = bottom
		for offset in stride(from: 4.0, through: 76.0, by: 4.0) {
			let next = ChatScrollMetrics(contentHeight: 5000, visibleMaxY: 5000 - offset, visibleHeight: 700)
			_ = controller.geometryChanged(from: previous, to: next, hasMessages: true)
			previous = next
		}
		#expect(nearBottomInvalidations.count == 0)
		#expect(scrollTargetsInvalidations.count == 0)
		#expect(controller.isNearBottom)
		#expect(!controller.scrollTargetsEnabled)

		// Crossing past the 80pt threshold invalidates each observed flag exactly once.
		let pastThreshold = ChatScrollMetrics(contentHeight: 5000, visibleMaxY: 4880, visibleHeight: 700)
		_ = controller.geometryChanged(from: previous, to: pastThreshold, hasMessages: true)
		#expect(nearBottomInvalidations.count == 1)
		#expect(scrollTargetsInvalidations.count == 1)
		#expect(!controller.isNearBottom)
		#expect(controller.scrollTargetsEnabled)

		// Further 4pt upward deceleration updates must NOT invalidate observed UI flags again.
		withObservationTracking {
			_ = controller.isNearBottom
			_ = controller.scrollTargetsEnabled
		} onChange: {
			nearBottomInvalidations.count += 1
		}
		previous = pastThreshold
		for offset in stride(from: 124.0, through: 2400.0, by: 20.0) {
			let next = ChatScrollMetrics(contentHeight: 5000, visibleMaxY: 5000 - offset, visibleHeight: 700)
			_ = controller.geometryChanged(from: previous, to: next, hasMessages: true)
			previous = next
		}
		controller.scrollPhaseChanged(isUserScrolling: false)
		#expect(nearBottomInvalidations.count == 1)
		#expect(!controller.following)
		#expect(!controller.isNearBottom)
		#expect(controller.scrollTargetsEnabled)
	}

	@MainActor
	@Test("jumpToBottom re-engages following and clears scrollTargetsEnabled")
	func jumpToBottomReengagesFollowing() {
		let controller = ChatScrollController()
		let bottom = ChatScrollMetrics(contentHeight: 5000, visibleMaxY: 5000, visibleHeight: 700)
		_ = controller.geometryChanged(from: bottom, to: bottom, hasMessages: true)
		controller.scrollPhaseChanged(isUserScrolling: true)
		let scrolledUp = ChatScrollMetrics(contentHeight: 5000, visibleMaxY: 2000, visibleHeight: 700)
		_ = controller.geometryChanged(from: bottom, to: scrolledUp, hasMessages: true)
		controller.scrollPhaseChanged(isUserScrolling: false)
		#expect(!controller.following)
		#expect(controller.scrollTargetsEnabled)

		controller.jumpToBottom()
		#expect(controller.following)
		#expect(!controller.scrollTargetsEnabled)
	}
}
