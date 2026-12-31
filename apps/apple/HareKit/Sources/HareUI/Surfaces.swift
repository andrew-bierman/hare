import SwiftUI

/// Material surface weight for cards and floating panels.
public enum HareSurfaceTone: Sendable {
	case regular
	case thin
	case ultraThin
	case elevated
}

private struct HareSurfaceModifier: ViewModifier {
	let tone: HareSurfaceTone
	let cornerRadius: CGFloat
	@Environment(\.accessibilityReduceTransparency) private var reduceTransparency

	func body(content: Content) -> some View {
		let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
		if reduceTransparency {
			content.background(
				tone == .elevated ? HareColors.tertiaryBackground : HareColors.secondaryBackground,
				in: shape
			)
		} else {
			content.background(material, in: shape)
		}
	}

	private var material: Material {
		switch tone {
		case .regular:
			return .regularMaterial
		case .thin:
			return .thinMaterial
		case .ultraThin:
			return .ultraThinMaterial
		case .elevated:
			return .thickMaterial
		}
	}
}

/// Visual style for Liquid Glass surfaces on iOS 26 / macOS 26+.
public enum HareGlassStyle: Sendable, Equatable {
	case regular
	case clear
	case interactive
}

private struct HareGlassSurfaceModifier: ViewModifier {
	let style: HareGlassStyle
	let cornerRadius: CGFloat
	@Environment(\.accessibilityReduceTransparency) private var reduceTransparency

	func body(content: Content) -> some View {
		let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
		if reduceTransparency {
			content.background(HareColors.secondaryBackground, in: shape)
		} else {
			#if compiler(>=6.2)
			if #available(iOS 26.0, macOS 26.0, watchOS 26.0, tvOS 26.0, *) {
				content.glassEffect(glass, in: shape)
			} else {
				content.background(.regularMaterial, in: shape)
			}
			#else
			content.background(.regularMaterial, in: shape)
			#endif
		}
	}

	#if compiler(>=6.2)
	@available(iOS 26.0, macOS 26.0, watchOS 26.0, tvOS 26.0, *)
	private var glass: Glass {
		switch style {
		case .regular: .regular
		case .clear: .clear
		case .interactive: .regular.interactive()
		}
	}
	#endif
}

private struct HareGlassCapsuleModifier: ViewModifier {
	let style: HareGlassStyle
	@Environment(\.accessibilityReduceTransparency) private var reduceTransparency

	func body(content: Content) -> some View {
		let shape = Capsule()
		if reduceTransparency {
			content.background(HareColors.secondaryBackground, in: shape)
		} else {
			#if compiler(>=6.2)
			if #available(iOS 26.0, macOS 26.0, watchOS 26.0, tvOS 26.0, *) {
				content.glassEffect(glass, in: shape)
			} else {
				content.background(.regularMaterial, in: shape)
			}
			#else
			content.background(.regularMaterial, in: shape)
			#endif
		}
	}

	#if compiler(>=6.2)
	@available(iOS 26.0, macOS 26.0, watchOS 26.0, tvOS 26.0, *)
	private var glass: Glass {
		switch style {
		case .regular: .regular
		case .clear: .clear
		case .interactive: .regular.interactive()
		}
	}
	#endif
}

/// Groups sibling glass surfaces on platforms that support Liquid Glass, falling back transparently on older OSes.
public struct HareGlassContainer<Content: View>: View {
	private let spacing: CGFloat
	private let content: Content

	public init(spacing: CGFloat = HareSpacing.sm, @ViewBuilder content: () -> Content) {
		self.spacing = spacing
		self.content = content()
	}

	public var body: some View {
		#if compiler(>=6.2)
		if #available(iOS 26.0, macOS 26.0, watchOS 26.0, tvOS 26.0, *) {
			GlassEffectContainer(spacing: spacing) {
				content
			}
		} else {
			content
		}
		#else
		content
		#endif
	}
}

extension View {
	/// Applies a semantic system material surface that respects Reduce Transparency.
	public func hareSurface(
		_ tone: HareSurfaceTone = .regular,
		cornerRadius: CGFloat = HareRadius.md
	) -> some View {
		modifier(HareSurfaceModifier(tone: tone, cornerRadius: cornerRadius))
	}

	/// Applies Liquid Glass on iOS 26 / macOS 26+ when available, falling back to `.regularMaterial` or opaque fill.
	public func hareGlassSurface(
		cornerRadius: CGFloat = HareRadius.lg,
		interactive: Bool = false
	) -> some View {
		hareGlassSurface(style: interactive ? .interactive : .regular, cornerRadius: cornerRadius)
	}

	/// Applies a styled Liquid Glass rounded-rectangle surface that respects Reduce Transparency.
	public func hareGlassSurface(
		style: HareGlassStyle,
		cornerRadius: CGFloat = HareRadius.lg
	) -> some View {
		modifier(HareGlassSurfaceModifier(style: style, cornerRadius: cornerRadius))
	}

	/// Applies native `Capsule()` Liquid Glass on iOS 26 / macOS 26+, falling back cleanly on older OSes.
	public func hareGlassCapsule(
		style: HareGlassStyle = .interactive
	) -> some View {
		modifier(HareGlassCapsuleModifier(style: style))
	}

	/// Styles a round button that floats over scrolling content. The system glass style takes its own taps; on
	/// iOS 26 a plain button there lets them through to the content behind.
	@ViewBuilder
	public func hareFloatingButtonStyle() -> some View {
		#if compiler(>=6.2) && (os(iOS) || os(macOS))
		if #available(iOS 26.0, macOS 26.0, *) {
			buttonStyle(.glass).buttonBorderShape(.circle)
		} else {
			buttonStyle(.plain).hareGlassCapsule(style: .interactive)
		}
		#else
		buttonStyle(.plain).hareGlassCapsule(style: .interactive)
		#endif
	}
}
