import Foundation
import Observation

/// Quantized scroll geometry snapshot observed from SwiftUI's `onScrollGeometryChange`.
public struct ChatScrollMetrics: Equatable, Sendable {
	/// Within the jump-to-bottom button threshold (80pt) of the bottom of the scroll view.
	public let isNearBottom: Bool
	/// Within the resting bottom zone (24pt) where returning to `.idle` can resume auto-follow.
	public let isAtBottom: Bool
	/// Within 40pt of the top, where earlier messages load.
	public let isNearTop: Bool
	/// Measurably short of the bottom on a scrollable thread (> 4pt below `visibleRect.maxY`).
	public let isBelowBottom: Bool
	/// Quantized content height (4pt buckets) so sub-pixel jitter does not retrigger auto-scroll.
	public let contentHeightBucket: Int
	/// Quantized viewport height (4pt buckets) so keyboard/fold shrinks re-pin when following.
	public let visibleHeightBucket: Int
	/// Quantized distance from the bottom edge (4pt buckets) for scroll-direction checks.
	public let distanceBucket: Int

	public init(contentHeight: Double, visibleMaxY: Double, visibleHeight: Double) {
		let distance = contentHeight - visibleMaxY
		isNearBottom = distance < 80
		isAtBottom = distance < 24
		isNearTop = visibleMaxY - visibleHeight < 40
		isBelowBottom = distance > 4 && contentHeight > visibleHeight
		contentHeightBucket = Int((contentHeight / 4).rounded())
		visibleHeightBucket = Int((visibleHeight / 4).rounded())
		distanceBucket = Int((max(0, distance) / 4).rounded())
	}
}

/// Decides when a chat transcript stays anchored to the bottom versus yields to the reader.
///
/// Opening a long thread (cached or streamed from the socket) can lay out before its rows
/// reach their full height, so a single `scrollTo(edge: .bottom)` lands halfway while real markdown and card
/// heights expand `contentSize.height`. Keeping `following` active across layout growth until the
/// reader starts scrolling ensures initial open and content expansion settle at the true bottom
/// without yanking the reader back during or after an upward scroll.
public struct ChatScrollPolicy: Equatable, Sendable {
	public var following = true
	public var isNearBottom = true
	/// True while the thread is scrollable and measurably above the bottom (> 4pt).
	public private(set) var isBelowBottom = false
	/// True across the entire user scroll gesture (`tracking`, `interacting`, and `decelerating`).
	public var isUserScrolling = false
	private var didReceiveInitialGeometry = false
	private var lastIsAtBottom = true
	private var lastDistanceBucket = 0
	private var gestureStartDistanceBucket = 0
	private var mayLoadEarlier = true

	public init(following: Bool = true, isNearBottom: Bool = true, isUserScrolling: Bool = false) {
		self.following = following
		self.isNearBottom = isNearBottom
		self.isUserScrolling = isUserScrolling
	}

	/// Hold scroll targets only once the reader has scrolled up on a tall thread; keeping them off
	/// on short threads prevents iPad from drawing a short thread blank after a send.
	public var scrollTargetsEnabled: Bool {
		!following && !isNearBottom
	}

	/// Auto-paging older messages on top-row appearance waits until the reader has scrolled up;
	/// otherwise mounting a long thread before it settles at the bottom prepends older pages and
	/// strands the scroll offset mid-thread.
	public var shouldAutoLoadOlder: Bool {
		!following && !isNearBottom
	}

	/// Updates scroll gesture state from `onScrollPhaseChange`. Any user touch, drag, or momentum
	/// deceleration (`tracking`, `interacting`, `decelerating`) yields control immediately; auto-follow
	/// only resumes once the scroll view reaches `.idle` flush at the bottom or after scrolling
	/// downward into the bottom resting zone (< 24pt).
	public mutating func scrollPhaseChanged(isUserScrolling scrolling: Bool) {
		let wasScrolling = isUserScrolling
		isUserScrolling = scrolling
		if scrolling {
			if !wasScrolling {
				gestureStartDistanceBucket = lastDistanceBucket
			}
			following = false
		} else if wasScrolling {
			let restedAtBottom =
				!isBelowBottom
				|| (lastIsAtBottom && lastDistanceBucket < gestureStartDistanceBucket)
			if restedAtBottom {
				following = true
			}
		}
	}

	/// Processes a geometry change and returns `true` when the view should re-pin to the bottom.
	public mutating func geometryChanged(
		from old: ChatScrollMetrics, to new: ChatScrollMetrics, hasMessages: Bool
	) -> Bool {
		let isInitial = !didReceiveInitialGeometry
		didReceiveInitialGeometry = true

		isNearBottom = new.isNearBottom
		isBelowBottom = new.isBelowBottom
		lastIsAtBottom = new.isAtBottom
		lastDistanceBucket = new.distanceBucket

		if !isUserScrolling, !following, new.isAtBottom,
			new.distanceBucket < old.distanceBucket,
			new.contentHeightBucket == old.contentHeightBucket,
			new.visibleHeightBucket == old.visibleHeightBucket
		{
			following = true
		}

		guard following, !isUserScrolling, hasMessages, new.isBelowBottom else {
			return false
		}
		// Re-scroll only on first geometry read, row height growth, or viewport shrink
		// (keyboard, Duo fold/rotation) — never merely because distance grew past 4pt.
		return isInitial
			|| new.contentHeightBucket > old.contentHeightBucket
			|| new.visibleHeightBucket < old.visibleHeightBucket
	}

	/// Whether the reader has just reached the top, so earlier messages should load. Once per visit, or a failed
	/// load would start again with every movement. Messages that appear above push the reader away from the top.
	/// That changes the height too, which alone never counts as reaching it.
	public mutating func reachedTop(from old: ChatScrollMetrics, to new: ChatScrollMetrics, canLoad: Bool) -> Bool {
		guard new.isNearTop else {
			mayLoadEarlier = true
			return false
		}
		guard canLoad, mayLoadEarlier, shouldAutoLoadOlder, new.contentHeightBucket == old.contentHeightBucket else { return false }
		mayLoadEarlier = false
		return true
	}

	/// Handles initial mount (`initial: true`) and changes to the newest message id.
	/// Returns `true` when the view should scroll to the bottom.
	public mutating func latestMessageChanged(
		previousID: String?, newID: String?, isUserMessage: Bool
	) -> Bool {
		guard newID != nil else { return false }
		if previousID == nil || isUserMessage {
			following = true
		}
		return following
	}

	/// Explicit tap on Jump-to-Bottom.
	public mutating func jumpToBottom() {
		following = true
	}
}

/// Observable wrapper around ``ChatScrollPolicy`` that only notifies SwiftUI when the two
/// view-rendered flags (`isNearBottom` and `scrollTargetsEnabled`) actually change.
///
/// Storing `ChatScrollPolicy` directly in `@State` causes every 4pt `onScrollGeometryChange`
/// distance-bucket update during a drag or momentum flick to invalidate the entire chat view
/// hierarchy on every frame, saturating the main thread during long-thread scrolling.
@MainActor
@Observable
public final class ChatScrollController {
	@ObservationIgnored
	public private(set) var policy: ChatScrollPolicy

	public private(set) var isNearBottom: Bool
	public private(set) var scrollTargetsEnabled: Bool

	public init(policy: ChatScrollPolicy = ChatScrollPolicy()) {
		self.policy = policy
		isNearBottom = policy.isNearBottom
		scrollTargetsEnabled = policy.scrollTargetsEnabled
	}

	public var following: Bool { policy.following }
	public var isUserScrolling: Bool { policy.isUserScrolling }
	public var isBelowBottom: Bool { policy.isBelowBottom }
	public var shouldAutoLoadOlder: Bool { policy.shouldAutoLoadOlder }

	public func scrollPhaseChanged(isUserScrolling scrolling: Bool) {
		policy.scrollPhaseChanged(isUserScrolling: scrolling)
		syncObservedState()
	}

	public func geometryChanged(
		from old: ChatScrollMetrics, to new: ChatScrollMetrics, hasMessages: Bool
	) -> Bool {
		let shouldScroll = policy.geometryChanged(from: old, to: new, hasMessages: hasMessages)
		syncObservedState()
		return shouldScroll
	}

	public func reachedTop(from old: ChatScrollMetrics, to new: ChatScrollMetrics, canLoad: Bool) -> Bool {
		policy.reachedTop(from: old, to: new, canLoad: canLoad)
	}

	public func latestMessageChanged(
		previousID: String?, newID: String?, isUserMessage: Bool
	) -> Bool {
		let shouldScroll = policy.latestMessageChanged(
			previousID: previousID, newID: newID, isUserMessage: isUserMessage)
		syncObservedState()
		return shouldScroll
	}

	public func jumpToBottom() {
		policy.jumpToBottom()
		syncObservedState()
	}

	private func syncObservedState() {
		if isNearBottom != policy.isNearBottom {
			isNearBottom = policy.isNearBottom
		}
		if scrollTargetsEnabled != policy.scrollTargetsEnabled {
			scrollTargetsEnabled = policy.scrollTargetsEnabled
		}
	}
}
