import Foundation

/// Quantized scroll geometry snapshot observed from SwiftUI's `onScrollGeometryChange`.
public struct ChatScrollMetrics: Equatable, Sendable {
	/// Within the bottom threshold (80pt) of the scroll view.
	public let isNearBottom: Bool
	/// Measurably short of the bottom on a scrollable thread (> 4pt below `visibleRect.maxY`).
	public let isBelowBottom: Bool
	/// Quantized content height (4pt buckets) so sub-pixel jitter does not retrigger auto-scroll.
	public let contentHeightBucket: Int

	public init(contentHeight: Double, visibleMaxY: Double, visibleHeight: Double) {
		let distance = contentHeight - visibleMaxY
		isNearBottom = distance < 80
		isBelowBottom = distance > 4 && contentHeight > visibleHeight
		contentHeightBucket = Int((contentHeight / 4).rounded())
	}
}

/// Decides when a chat transcript stays anchored to the bottom versus yields to the reader.
///
/// Opening a long `LazyVStack` thread (cached or streamed from the socket) lays out estimated row
/// heights first, so a single `scrollTo(edge: .bottom)` lands halfway while real markdown and card
/// heights expand `contentSize.height`. Keeping `following` active across layout growth until the
/// reader explicitly drags ensures initial open and content expansion settle at the true bottom.
public struct ChatScrollPolicy: Equatable, Sendable {
	public var following = true
	public var isNearBottom = true
	public var isUserDragging = false
	private var didReceiveInitialGeometry = false

	public init(following: Bool = true, isNearBottom: Bool = true, isUserDragging: Bool = false) {
		self.following = following
		self.isNearBottom = isNearBottom
		self.isUserDragging = isUserDragging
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

	/// Updates drag state from `onScrollPhaseChange`. Any user drag immediately yields control;
	/// releasing a drag while resting near the bottom re-engages auto-follow.
	public mutating func scrollPhaseChanged(isUserDragging dragging: Bool) {
		isUserDragging = dragging
		if dragging {
			following = false
		} else if isNearBottom {
			following = true
		}
	}

	/// Processes a geometry change and returns `true` when the view should re-pin to the bottom.
	public mutating func geometryChanged(
		from old: ChatScrollMetrics, to new: ChatScrollMetrics, hasMessages: Bool
	) -> Bool {
		let isInitial = !didReceiveInitialGeometry
		didReceiveInitialGeometry = true

		isNearBottom = new.isNearBottom
		if !old.isNearBottom, new.isNearBottom, !isUserDragging {
			following = true
		}

		guard following, !isUserDragging, hasMessages, new.isBelowBottom else {
			return false
		}
		// Re-scroll on first geometry read, whenever lazy row realization grows content height,
		// or when a viewport shrink (keyboard, Duo fold/rotation) pushes the bottom out of view.
		return isInitial || new.contentHeightBucket != old.contentHeightBucket || !old.isBelowBottom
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
