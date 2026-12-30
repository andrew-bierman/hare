#if !os(watchOS) && !os(tvOS)
import AIElementsSwift
#endif
import Foundation
import SwiftUI

/// Lifecycle state for `HareAIImagePreview`, independent of `AIElementsSwift` so the app target
/// never imports `AIElementsSwift` directly.
public enum HareImagePreviewState: Equatable, Sendable {
	case loading(message: String? = nil)
	case ready
	case failed(message: String? = nil)

	public var isLoading: Bool {
		if case .loading = self { return true }
		return false
	}

	public var isReady: Bool {
		if case .ready = self { return true }
		return false
	}

	public var isFailed: Bool {
		if case .failed = self { return true }
		return false
	}

	public var statusLabel: String {
		switch self {
		case .loading(let message):
			return HareImagePreviewMetadata.trimmedNonEmpty(message) ?? "Loading image…"
		case .ready:
			return "Ready"
		case .failed(let message):
			return HareImagePreviewMetadata.trimmedNonEmpty(message) ?? "Failed to load image"
		}
	}

	#if !os(watchOS) && !os(tvOS)
	var aiImagePreviewState: AIImagePreviewState {
		switch self {
		case .loading(let message):
			.loading(progress: nil, message: message)
		case .ready:
			.ready
		case .failed(let message):
			.failed(message: message)
		}
	}
	#endif
}

/// Pure, cross-platform image attachment metadata bridged onto `AIElementsSwift.AIImageMetadata`.
public struct HareImagePreviewMetadata: Equatable, Hashable, Sendable {
	public let fileName: String?
	public let mediaType: String?
	public let pixelWidth: Int?
	public let pixelHeight: Int?
	public let byteCount: Int?
	public let caption: String?
	public let altText: String?

	public init(
		fileName: String? = nil,
		mediaType: String? = nil,
		pixelWidth: Int? = nil,
		pixelHeight: Int? = nil,
		byteCount: Int? = nil,
		caption: String? = nil,
		altText: String? = nil
	) {
		self.fileName = Self.trimmedNonEmpty(fileName)
		self.mediaType = Self.trimmedNonEmpty(mediaType)
		if let w = pixelWidth, let h = pixelHeight, w > 0, h > 0 {
			self.pixelWidth = w
			self.pixelHeight = h
		} else {
			self.pixelWidth = nil
			self.pixelHeight = nil
		}
		self.byteCount = byteCount.map { max(0, $0) }
		self.caption = Self.trimmedNonEmpty(caption)
		self.altText = Self.trimmedNonEmpty(altText)
	}

	/// Uppercase short format label extracted from a MIME type (e.g. `"image/png"` -> `"PNG"`).
	public var shortFormatLabel: String? {
		guard let raw = mediaType else { return nil }
		let primary = raw.split(separator: ";", maxSplits: 1).first.map(String.init) ?? raw
		let subtype = primary.split(separator: "/", maxSplits: 1).dropFirst().first.map(String.init) ?? primary
		let base = subtype.split(separator: "+", maxSplits: 1).first.map(String.init) ?? subtype
		let cleaned = base.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
		return cleaned.isEmpty ? nil : cleaned
	}

	/// Formatted pixel size (`"1920 × 1080"`), or `nil` when dimensions are unknown or invalid.
	public var formattedDimensions: String? {
		guard let w = pixelWidth, let h = pixelHeight else { return nil }
		return "\(w) × \(h)"
	}

	/// Positive width-to-height ratio when dimensions are valid.
	public var aspectRatio: CGFloat? {
		guard let w = pixelWidth, let h = pixelHeight else { return nil }
		return CGFloat(w) / CGFloat(h)
	}

	/// Deterministic decimal byte-count label (`"512 B"`, `"24.5 KB"`, `"1.4 MB"`).
	public var formattedByteCount: String? {
		guard let bytes = byteCount else { return nil }
		return Self.formatByteCount(bytes)
	}

	static func trimmedNonEmpty(_ value: String?) -> String? {
		guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines),
			!trimmed.isEmpty
		else {
			return nil
		}
		return trimmed
	}

	static func formatByteCount(_ bytes: Int) -> String {
		let clamped = max(0, bytes)
		if clamped < 1_000 { return "\(clamped) B" }
		if clamped < 1_000_000 { return "\(formatOneDecimal(Double(clamped) / 1_000.0)) KB" }
		if clamped < 1_000_000_000 { return "\(formatOneDecimal(Double(clamped) / 1_000_000.0)) MB" }
		return "\(formatOneDecimal(Double(clamped) / 1_000_000_000.0)) GB"
	}

	private static func formatOneDecimal(_ value: Double) -> String {
		let scaled = Int((value * 10.0).rounded())
		return "\(scaled / 10).\(abs(scaled % 10))"
	}

	#if !os(watchOS) && !os(tvOS)
	var aiImageMetadata: AIImageMetadata {
		let dims: AIImageDimensions?
		if let w = pixelWidth, let h = pixelHeight {
			dims = AIImageDimensions(width: w, height: h)
		} else {
			dims = nil
		}
		return AIImageMetadata(
			altText: altText,
			caption: caption,
			mediaType: mediaType,
			dimensions: dims,
			byteCount: byteCount,
			modelName: nil,
			fileName: fileName
		)
	}
	#endif
}

/// Bridges Hare image attachments onto `AIElementsSwift.AIImagePreview` with Liquid Glass styling,
/// format & aspect-ratio badges, shimmer loading, retry recovery, and copy/expand actions.
public struct HareAIImagePreview<Content: View>: View {
	private let state: HareImagePreviewState
	private let metadata: HareImagePreviewMetadata
	private let aspectRatio: CGFloat?
	private let onCopy: (() -> Void)?
	private let onExpand: (() -> Void)?
	private let onRetry: (() -> Void)?
	private let content: () -> Content

	public init(
		state: HareImagePreviewState = .ready,
		metadata: HareImagePreviewMetadata = HareImagePreviewMetadata(),
		aspectRatio: CGFloat? = nil,
		onCopy: (() -> Void)? = nil,
		onExpand: (() -> Void)? = nil,
		onRetry: (() -> Void)? = nil,
		@ViewBuilder content: @escaping () -> Content
	) {
		self.state = state
		self.metadata = metadata
		self.aspectRatio = aspectRatio
		self.onCopy = onCopy
		self.onExpand = onExpand
		self.onRetry = onRetry
		self.content = content
	}

	public var body: some View {
		#if !os(watchOS) && !os(tvOS)
		AIImagePreview(
			state: state.aiImagePreviewState,
			metadata: metadata.aiImageMetadata,
			aspectRatio: aspectRatio,
			onCopy: onCopy,
			onSave: nil,
			onExpand: onExpand,
			onRetry: onRetry,
			content: content
		)
		.hareAIElementsTheme()
		#else
		VStack(alignment: .leading, spacing: HareSpacing.xs) {
			switch state {
			case .loading:
				ProgressView(state.statusLabel)
					.font(HareTypography.caption)
					.padding(HareSpacing.md)
			case .failed:
				VStack(spacing: HareSpacing.xs) {
					Label(state.statusLabel, systemImage: "exclamationmark.triangle")
						.font(HareTypography.caption)
						.foregroundStyle(.secondary)
					if let onRetry {
						Button("Retry", action: onRetry)
							.font(HareTypography.caption)
					}
				}
				.padding(HareSpacing.md)
			case .ready:
				content()
			}
			if let fileName = metadata.fileName {
				Text(fileName)
					.font(HareTypography.caption.weight(.medium))
					.lineLimit(1)
					.padding(.horizontal, HareSpacing.sm)
					.padding(.bottom, HareSpacing.xs)
			}
		}
		.hareSurface(.regular, cornerRadius: HareRadius.lg)
		.overlay(
			RoundedRectangle(cornerRadius: HareRadius.lg, style: .continuous)
				.strokeBorder(HareColors.separator.opacity(0.35))
		)
		#endif
	}
}
