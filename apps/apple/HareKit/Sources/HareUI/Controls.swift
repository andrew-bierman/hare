import SwiftUI

/// Semantic tone for status badges.
public enum HareBadgeTone: Equatable, Sendable {
	case neutral
	case info
	case success
	case warning
	case error

	public var foregroundColor: Color {
		switch self {
		case .neutral: return HareColors.secondaryLabel
		case .info: return HareColors.info
		case .success: return HareColors.success
		case .warning: return HareColors.warning
		case .error: return HareColors.error
		}
	}

	public var backgroundColor: Color {
		foregroundColor.opacity(0.14)
	}
}

/// Primary prominent action button style.
public struct HarePrimaryButtonStyle: ButtonStyle {
	@Environment(\.isEnabled) private var isEnabled

	public init() {}

	public func makeBody(configuration: Configuration) -> some View {
		configuration.label
			.font(HareTypography.headline)
			.padding(.horizontal, HareSpacing.lg)
			.padding(.vertical, HareSpacing.sm)
			.frame(minHeight: 40)
			.foregroundStyle(.white)
			.background(
				HareColors.accent.opacity(isEnabled ? (configuration.isPressed ? 0.8 : 1.0) : 0.4),
				in: RoundedRectangle(cornerRadius: HareRadius.md, style: .continuous)
			)
	}
}

/// Secondary bordered/tinted action button style.
public struct HareSecondaryButtonStyle: ButtonStyle {
	@Environment(\.isEnabled) private var isEnabled

	public init() {}

	public func makeBody(configuration: Configuration) -> some View {
		configuration.label
			.font(HareTypography.subheadline.weight(.medium))
			.padding(.horizontal, HareSpacing.md)
			.padding(.vertical, HareSpacing.sm)
			.frame(minHeight: 36)
			.foregroundStyle(isEnabled ? HareColors.label : HareColors.tertiaryLabel)
			.background(
				HareColors.secondaryBackground.opacity(configuration.isPressed ? 0.7 : 1.0),
				in: RoundedRectangle(cornerRadius: HareRadius.md, style: .continuous)
			)
	}
}

/// Padded container card using `HareSpacing` and `hareSurface`.
public struct HareCard<Content: View>: View {
	private let tone: HareSurfaceTone
	private let padding: CGFloat
	private let content: Content

	public init(
		tone: HareSurfaceTone = .regular,
		padding: CGFloat = HareSpacing.lg,
		@ViewBuilder content: () -> Content
	) {
		self.tone = tone
		self.padding = padding
		self.content = content()
	}

	public var body: some View {
		content
			.padding(padding)
			.hareSurface(tone, cornerRadius: HareRadius.lg)
	}
}

/// Compact coloured label for statuses, counts, and capability tags.
public struct HareBadge: View, Equatable {
	private let text: String
	private let systemImage: String?
	private let tone: HareBadgeTone

	public init(_ text: String, systemImage: String? = nil, tone: HareBadgeTone = .neutral) {
		self.text = text
		self.systemImage = systemImage
		self.tone = tone
	}

	nonisolated public static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.text == rhs.text
			&& lhs.systemImage == rhs.systemImage
			&& lhs.tone == rhs.tone
	}

	public var body: some View {
		HStack(spacing: HareSpacing.xs) {
			if let systemImage {
				Image(systemName: systemImage)
					.accessibilityHidden(true)
			}
			Text(text)
		}
		.font(HareTypography.caption2.weight(.medium))
		.foregroundStyle(tone.foregroundColor)
	}
}

/// Consistent section header with optional subtitle and trailing action.
public struct HareSectionHeader<Accessory: View>: View {
	private let title: String
	private let subtitle: String?
	private let accessory: Accessory

	public init(
		_ title: String,
		subtitle: String? = nil,
		@ViewBuilder accessory: () -> Accessory = { EmptyView() }
	) {
		self.title = title
		self.subtitle = subtitle
		self.accessory = accessory()
	}

	public var body: some View {
		HStack(alignment: .firstTextBaseline, spacing: HareSpacing.sm) {
			VStack(alignment: .leading, spacing: HareSpacing.xxs) {
				Text(title)
					.font(HareTypography.headline)
					.foregroundStyle(HareColors.label)
					.accessibilityAddTraits(.isHeader)
				if let subtitle, !subtitle.isEmpty {
					Text(subtitle)
						.font(HareTypography.caption)
						.foregroundStyle(HareColors.secondaryLabel)
				}
			}
			Spacer(minLength: HareSpacing.sm)
			accessory
		}
	}
}

/// Dynamic-Type-friendly list row with optional leading/trailing slots and no fixed text widths.
public struct HareListRow<Leading: View, Trailing: View>: View {
	private let title: String
	private let subtitle: String?
	private let leading: Leading
	private let trailing: Trailing

	public init(
		title: String,
		subtitle: String? = nil,
		@ViewBuilder leading: () -> Leading = { EmptyView() },
		@ViewBuilder trailing: () -> Trailing = { EmptyView() }
	) {
		self.title = title
		self.subtitle = subtitle
		self.leading = leading()
		self.trailing = trailing()
	}

	public var body: some View {
		HStack(alignment: .center, spacing: HareSpacing.md) {
			leading
			VStack(alignment: .leading, spacing: HareSpacing.xxs) {
				Text(title)
					.font(HareTypography.body)
					.foregroundStyle(HareColors.label)
				if let subtitle, !subtitle.isEmpty {
					Text(subtitle)
						.font(HareTypography.caption)
						.foregroundStyle(HareColors.secondaryLabel)
				}
			}
			.frame(maxWidth: .infinity, alignment: .leading)
			trailing
		}
		.padding(.vertical, HareSpacing.xs)
	}
}

/// Icon-only dismiss toolbar button with VoiceOver label.
public struct HareDismissButton: View {
	private let label: String
	private let action: () -> Void

	public init(_ label: String = "Done", action: @escaping () -> Void) {
		self.label = label
		self.action = action
	}

	public var body: some View {
		Button(label, systemImage: "xmark", action: action)
			.labelStyle(.iconOnly)
			.accessibilityLabel(label)
	}
}

/// Icon-only refresh toolbar button with VoiceOver label.
public struct HareRefreshButton: View {
	private let label: String
	private let isDisabled: Bool
	private let action: () -> Void

	public init(_ label: String = "Refresh", isDisabled: Bool = false, action: @escaping () -> Void) {
		self.label = label
		self.isDisabled = isDisabled
		self.action = action
	}

	public var body: some View {
		Button(label, systemImage: "arrow.clockwise", action: action)
			.labelStyle(.iconOnly)
			.accessibilityLabel(label)
			.disabled(isDisabled)
	}
}

/// Icon-only minimize/collapse toolbar button with VoiceOver label.
public struct HareMinimizeButton: View {
	private let label: String
	private let action: () -> Void

	public init(_ label: String = "Minimize", action: @escaping () -> Void) {
		self.label = label
		self.action = action
	}

	public var body: some View {
		Button(label, systemImage: "chevron.down", action: action)
			.labelStyle(.iconOnly)
			.accessibilityLabel(label)
	}
}

public extension View {
	/// Caps icon-only controls at the first accessibility size, as system bars do, so they never crowd out the
	/// text beside them or cover the thread. Text itself always follows the full size.
	func hareIconControlTextSize(upTo limit: DynamicTypeSize = .accessibility1) -> some View {
		dynamicTypeSize(...limit)
	}

	/// Fades the content that scrolls under controls floating over its end.
	@ViewBuilder
	func hareFadedBottomEdge() -> some View {
		#if compiler(>=6.2)
			if #available(iOS 26.0, macOS 26.0, watchOS 26.0, tvOS 26.0, *) {
				scrollEdgeEffectStyle(.soft, for: .bottom)
			} else {
				self
			}
		#else
			self
		#endif
	}

	/// Attaches controls that float over the end of a scroll view. On iOS 26 and macOS 26 the system fades the
	/// content scrolling under them. Large text stays readable through that fade, and the Mac's fade is too
	/// light, so there the bar is solid.
	func hareBottomBar(@ViewBuilder content: () -> some View) -> some View {
		modifier(HareBottomBarModifier(bar: content()))
	}
}

private struct HareBottomBarModifier<Bar: View>: ViewModifier {
	let bar: Bar
	@Environment(\.dynamicTypeSize) private var dynamicTypeSize

	private var isSolid: Bool {
		#if os(macOS)
			true
		#else
			dynamicTypeSize.isAccessibilitySize
		#endif
	}

	private var filledBar: some View {
		bar.background(isSolid ? AnyShapeStyle(.background) : AnyShapeStyle(.clear), ignoresSafeAreaEdges: .bottom)
	}

	func body(content: Content) -> some View {
		#if compiler(>=6.2)
			if #available(iOS 26.0, macOS 26.0, watchOS 26.0, tvOS 26.0, *) {
				content.safeAreaBar(edge: .bottom) { filledBar }
			} else {
				content.safeAreaInset(edge: .bottom) { filledBar }
			}
		#else
			content.safeAreaInset(edge: .bottom) { filledBar }
		#endif
	}
}
