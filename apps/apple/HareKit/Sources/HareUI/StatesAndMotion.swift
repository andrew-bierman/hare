import SwiftUI

/// Reduce-Motion-aware animation presets.
public enum HareMotion {
	public static let standard: Animation = .easeInOut(duration: 0.22)
	public static let snappy: Animation = .spring(response: 0.28, dampingFraction: 0.85)
	public static let gentle: Animation = .easeOut(duration: 0.3)

	/// Returns `nil` when `reduceMotion` is enabled so transitions become instant.
	public static func animation(_ base: Animation = standard, reduceMotion: Bool) -> Animation? {
		reduceMotion ? nil : base
	}
}

/// Semantic haptic feedback kinds mapped to SwiftUI `SensoryFeedback`.
public enum HareHapticKind: Sendable {
	case success
	case warning
	case error
	case impact
	case selection

	public var sensoryFeedback: SensoryFeedback {
		switch self {
		case .success: return .success
		case .warning: return .warning
		case .error: return .error
		case .impact: return .impact(weight: .light)
		case .selection: return .selection
		}
	}
}

extension View {
	/// Attaches platform-appropriate sensory feedback to a trigger value.
	public func hareSensoryFeedback<T: Equatable>(
		_ kind: HareHapticKind,
		trigger: T
	) -> some View {
		sensoryFeedback(kind.sensoryFeedback, trigger: trigger)
	}

	/// Attaches platform-appropriate sensory feedback only when `condition` returns `true` for a change.
	public func hareSensoryFeedback<T: Equatable>(
		_ kind: HareHapticKind,
		trigger: T,
		condition: @escaping (_ oldValue: T, _ newValue: T) -> Bool
	) -> some View {
		sensoryFeedback(kind.sensoryFeedback, trigger: trigger, condition: condition)
	}
}

/// Redacted loading placeholder that respects Reduce Motion.
public struct HareSkeletonPlaceholder<Content: View>: View {
	private let isLoading: Bool
	private let content: Content
	@Environment(\.accessibilityReduceMotion) private var reduceMotion

	public init(isLoading: Bool = true, @ViewBuilder content: () -> Content) {
		self.isLoading = isLoading
		self.content = content()
	}

	public var body: some View {
		content
			.redacted(reason: isLoading ? .placeholder : [])
			.animation(HareMotion.animation(.easeInOut(duration: 0.2), reduceMotion: reduceMotion), value: isLoading)
	}
}

/// Inline error callout with an optional retry button.
public struct HareInlineErrorView: View {
	private let message: String
	private let retryTitle: String
	private let retryAccessibilityIdentifier: String?
	private let onRetry: (() -> Void)?

	public init(
		_ message: String,
		retryTitle: String = "Try Again",
		retryAccessibilityIdentifier: String? = nil,
		onRetry: (() -> Void)? = nil
	) {
		self.message = message
		self.retryTitle = retryTitle
		self.retryAccessibilityIdentifier = retryAccessibilityIdentifier
		self.onRetry = onRetry
	}

	public var body: some View {
		HStack(alignment: .center, spacing: HareSpacing.sm) {
			Image(systemName: "exclamationmark.triangle.fill")
				.foregroundStyle(HareColors.error)
				.accessibilityHidden(true)
			Text(message)
				.font(HareTypography.caption)
				.foregroundStyle(HareColors.label)
				.frame(maxWidth: .infinity, alignment: .leading)
			if let onRetry {
				if let retryAccessibilityIdentifier {
					Button(retryTitle, action: onRetry)
						.font(HareTypography.caption.weight(.semibold))
						.buttonStyle(.bordered)
						.accessibilityIdentifier(retryAccessibilityIdentifier)
				} else {
					Button(retryTitle, action: onRetry)
						.font(HareTypography.caption.weight(.semibold))
						.buttonStyle(.bordered)
				}
			}
		}
		.padding(HareSpacing.md)
		.background(HareColors.error.opacity(0.1), in: RoundedRectangle(cornerRadius: HareRadius.md, style: .continuous))
	}
}

/// Reduce-Motion-aware shimmer status label for streaming and in-progress states.
public struct HareShimmer: View, Equatable {
	private let text: String
	@Environment(\.accessibilityReduceMotion) private var reduceMotion
	@State private var phase: CGFloat = -1

	public init(_ text: String) {
		self.text = text
	}

	nonisolated public static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.text == rhs.text
	}

	public var body: some View {
		Text(verbatim: text)
			.foregroundStyle(HareColors.secondaryLabel)
			.overlay {
				if !reduceMotion {
					LinearGradient(
						stops: [
							.init(color: .clear, location: 0),
							.init(color: HareColors.label.opacity(0.75), location: 0.5),
							.init(color: .clear, location: 1),
						],
						startPoint: UnitPoint(x: phase - 0.35, y: 0.5),
						endPoint: UnitPoint(x: phase + 0.35, y: 0.5)
					)
					.mask(Text(verbatim: text))
					.allowsHitTesting(false)
					.accessibilityHidden(true)
					.onAppear {
						withAnimation(.linear(duration: 1.4).repeatForever(autoreverses: false)) {
							phase = 2
						}
					}
				}
			}
	}
}
