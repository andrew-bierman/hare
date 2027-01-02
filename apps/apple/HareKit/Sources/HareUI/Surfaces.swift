#if !os(watchOS) && !os(tvOS)
import AIElementsSwift
import SwiftUI

public extension View {
	/// Liquid Glass for a control that floats above the thread, such as the composer. Content never uses it.
	func hareGlassSurface(cornerRadius: CGFloat = HareRadius.lg, interactive: Bool = false) -> some View {
		liquidGlassSurface(style: interactive ? .interactive : .regular, cornerRadius: cornerRadius)
	}

	/// Styles a round button that floats over scrolling content. The system glass style takes its own taps; on
	/// iOS 26 a plain button there lets them through to the content behind.
	@ViewBuilder
	func hareFloatingButtonStyle() -> some View {
		#if compiler(>=6.2)
		if #available(iOS 26.0, macOS 26.0, *) {
			buttonStyle(.glass).buttonBorderShape(.circle)
		} else {
			buttonStyle(.bordered).buttonBorderShape(.circle).background(.regularMaterial, in: .circle)
		}
		#else
		buttonStyle(.bordered).buttonBorderShape(.circle).background(.regularMaterial, in: .circle)
		#endif
	}
}

/// Draws no box of its own. A list row is already a box, so a grouped component inside one stays flat.
/// Set it on the component, never on the `Form`: the Mac draws a grouped form's own boxes with this style.
public struct HareRowGroupBoxStyle: GroupBoxStyle {
	public init() {}

	public func makeBody(configuration: Configuration) -> some View {
		VStack(alignment: .leading, spacing: HareSpacing.sm) {
			configuration.label
			configuration.content
		}
	}
}

public extension GroupBoxStyle where Self == HareRowGroupBoxStyle {
	static var row: HareRowGroupBoxStyle { .init() }
}
#endif
