import HareKit
import HareUI
import SwiftUI

extension View {
	/// For a `List` or `Form`: it fills the width, background included, and only its rows are held to the
	/// readable measure. Components inside its rows draw no box of their own. Never cap the list itself with `.frame(maxWidth:)`, which cuts the background off.
	func readableListWidth() -> some View {
		modifier(ReadableListWidth())
	}
}

private struct ReadableListWidth: ViewModifier {
	@State private var width: CGFloat = 0

	func body(content: Content) -> some View {
		content
			// Not `contentMargins`: beside an open sidebar that margin is swallowed on the leading side, which
			// leaves the rows off centre. Safe-area padding adds to the sidebar's inset.
			.safeAreaPadding(.horizontal, AdaptiveLayoutMetrics.readablePadding(forWidth: width))
			.groupBoxStyle(.row)
			.onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
	}
}
