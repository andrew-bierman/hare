import SwiftUI

#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

/// Shared spacing scale (4 / 8 / 12 / 16 / 24 pt) for Hare native views.
public enum HareSpacing {
	public static let xxs: CGFloat = 2
	public static let xs: CGFloat = 4
	public static let sm: CGFloat = 8
	public static let md: CGFloat = 12
	public static let lg: CGFloat = 16
	public static let xl: CGFloat = 24
	public static let xxl: CGFloat = 32
}

/// Shared corner radius scale for cards, pills, and glass surfaces.
public enum HareRadius {
	public static let sm: CGFloat = 8
	public static let md: CGFloat = 12
	public static let lg: CGFloat = 16
	public static let xl: CGFloat = 20
	public static let pill: CGFloat = 999
}

/// System fonts and Dynamic Type text styles. Never hardcodes fixed pixel sizes without scaling.
public enum HareTypography {
	public static let largeTitle: Font = .largeTitle
	public static let title: Font = .title
	public static let title2: Font = .title2
	public static let title3: Font = .title3
	public static let headline: Font = .headline
	public static let subheadline: Font = .subheadline
	public static let body: Font = .body
	public static let callout: Font = .callout
	public static let footnote: Font = .footnote
	public static let caption: Font = .caption
	public static let caption2: Font = .caption2
	public static let monoBody: Font = .system(.body, design: .monospaced)
	public static let monoCaption: Font = .system(.caption, design: .monospaced)
}

/// Semantic color palette backed by system dynamic colors (zero `Color(red:)` literals).
public enum HareColors {
	public static let accent: Color = .accentColor
	public static let label: Color = .primary
	public static let secondaryLabel: Color = .secondary
	public static let tertiaryLabel: Color = Color.secondary.opacity(0.75)

	public static let success: Color = .green
	public static let warning: Color = .orange
	public static let error: Color = .red
	public static let info: Color = .blue

	public static var background: Color {
		#if canImport(UIKit)
		#if os(watchOS) || os(tvOS)
		return Color.black
		#else
		return Color(uiColor: .systemBackground)
		#endif
		#elseif canImport(AppKit)
		return Color(nsColor: .windowBackgroundColor)
		#else
		return Color.clear
		#endif
	}

	public static var secondaryBackground: Color {
		#if canImport(UIKit)
		#if os(watchOS) || os(tvOS)
		return Color.gray.opacity(0.2)
		#else
		return Color(uiColor: .secondarySystemBackground)
		#endif
		#elseif canImport(AppKit)
		return Color(nsColor: .controlBackgroundColor)
		#else
		return Color.gray.opacity(0.15)
		#endif
	}

	public static var tertiaryBackground: Color {
		#if canImport(UIKit)
		#if os(watchOS) || os(tvOS)
		return Color.gray.opacity(0.3)
		#else
		return Color(uiColor: .tertiarySystemBackground)
		#endif
		#elseif canImport(AppKit)
		return Color(nsColor: .underPageBackgroundColor)
		#else
		return Color.gray.opacity(0.2)
		#endif
	}

	public static var separator: Color {
		#if canImport(UIKit)
		#if os(watchOS) || os(tvOS)
		return Color.gray.opacity(0.35)
		#else
		return Color(uiColor: .separator)
		#endif
		#elseif canImport(AppKit)
		return Color(nsColor: .separatorColor)
		#else
		return Color.gray.opacity(0.3)
		#endif
	}
}
