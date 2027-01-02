import HareKit
import HareUI
import SwiftUI

extension View {
	/// For a `List` or `Form`: it fills the width, background included, and only its rows are held to the
	/// readable measure. Never cap the list itself with `.frame(maxWidth:)`, which cuts the background off.
	/// `isScreen`: a full screen rather than a sheet, whose title moves over the rows when they are centred.
	func readableListWidth(isScreen: Bool = false) -> some View {
		modifier(ReadableListWidth(isScreen: isScreen))
	}
}

private struct ReadableListWidth: ViewModifier {
	let isScreen: Bool
	@State private var width: CGFloat = 0

	func body(content: Content) -> some View {
		let padding = AdaptiveLayoutMetrics.readablePadding(forWidth: width)
		content
			#if os(macOS)
				// Safe-area padding would also pull in the scroll bar and the blur under the toolbar.
				.contentMargins(.horizontal, padding > 0 ? padding : nil, for: .scrollContent)
			#else
				// Not `contentMargins`: beside an open sidebar that margin is swallowed on the leading side, which
				// leaves the rows off centre. Safe-area padding adds to the sidebar's inset.
				.safeAreaPadding(.horizontal, padding)
			#endif
			.onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
			#if os(iOS)
				.modifier(CentredTitle(isOn: isScreen, isWide: padding > 0))
			#endif
	}
}

#if os(iOS)
	/// A large title stays at the pane's edge, far from centred rows; the bar's own title is centred too. Sheets are
	/// left alone, because setting any mode here would override theirs.
	private struct CentredTitle: ViewModifier {
		let isOn: Bool
		let isWide: Bool

		func body(content: Content) -> some View {
			if isOn {
				content.toolbarTitleDisplayMode(isWide ? .inline : .automatic)
			} else {
				content
			}
		}
	}
#endif
