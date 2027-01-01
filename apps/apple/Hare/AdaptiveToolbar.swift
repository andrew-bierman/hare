import SwiftUI

/// Relative visibility priority for toolbar actions when horizontal or vertical bar space tightens.
enum DuoToolbarPriority: Equatable {
	case high
	case low
}

/// Pins a primary trailing toolbar action on iOS 27+ (`.topBarPinnedTrailing`) so it never moves into
/// overflow or drifts vertically as conditional items appear and disappear; falls back to `.primaryAction`.
struct PinnedTrailingToolbarItem<Content: View>: ToolbarContent {
	let content: Content

	init(@ViewBuilder content: () -> Content) {
		self.content = content()
	}

	var body: some ToolbarContent {
		#if os(iOS) && compiler(>=6.4)
			if #available(iOS 27, *) {
				ToolbarItem(placement: .topBarPinnedTrailing) {
					content
				}
			} else {
				ToolbarItem(placement: .primaryAction) {
					content
				}
			}
		#else
			ToolbarItem(placement: .primaryAction) {
				content
			}
		#endif
	}
}

extension ToolbarContent {
	/// Shows a title as plain text. macOS 26 otherwise draws the glass it gives buttons behind it.
	@ToolbarContentBuilder
	func plainTitleBackground() -> some ToolbarContent {
		#if os(macOS) && compiler(>=6.2)
			if #available(macOS 26.0, *) {
				self.sharedBackgroundVisibility(.hidden)
			} else {
				self
			}
		#else
			self
		#endif
	}

	/// Hints to iOS 27+ adaptive toolbars which items stay visible longest and which overflow first.
	@ToolbarContentBuilder
	func duoVisibilityPriority(_ priority: DuoToolbarPriority) -> some ToolbarContent {
		#if os(iOS) && compiler(>=6.4)
			if #available(iOS 27, *) {
				self.visibilityPriority(priority == .high ? .high : .low)
			} else {
				self
			}
		#else
			self
		#endif
	}
}

extension View {
	/// Keeps toolbar actions visible ahead of tab destinations when a vertical bar is tight (iOS 27.1+).
	///
	/// Guarded by `canImport(SwiftUI, _version: 8.0.85)` because Xcode 27.0 and 27.1 share Swift 6.4
	/// while vertical-bar APIs arrived in the iOS 27.1 SDK (`8.0.85+` vs `8.0.84.x` in 27.0).
	@ViewBuilder
	func duoPrefersToolbarItemsInVerticalBar() -> some View {
		#if os(iOS) && compiler(>=6.4) && canImport(SwiftUI, _version: 8.0.85)
			if #available(iOS 27.1, *) {
				toolbarVerticalCompressionBehavior(.prefersToolbarItems)
			} else {
				self
			}
		#else
			self
		#endif
	}

	/// Opts a narrow exception (such as a lone-action sheet or bottom-heavy call view) out of vertical
	/// bar adaptation so the bar doesn't cost more width than it saves (iOS 27.1+).
	@ViewBuilder
	func duoDisablesVerticalToolbar() -> some View {
		#if os(iOS) && compiler(>=6.4) && canImport(SwiftUI, _version: 8.0.85)
			if #available(iOS 27.1, *) {
				toolbarVerticalBehavior(.disabled)
			} else {
				self
			}
		#else
			self
		#endif
	}
}
