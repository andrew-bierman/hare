import HareKit
import SwiftUI

extension View {
	/// For a `List` or `Form`: it fills the width, background included, and only its rows are held to the
	/// readable measure. Never cap the list itself with `.frame(maxWidth:)`, which cuts the background off.
	func readableListWidth() -> some View {
		modifier(ReadableListWidth())
	}
}

private struct ReadableListWidth: ViewModifier {
	@State private var width: CGFloat = 0

	func body(content: Content) -> some View {
		content
			.contentMargins(
				.horizontal, AdaptiveLayoutMetrics.readableMargin(forWidth: width), for: .scrollContent)
		.onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
	}
}
