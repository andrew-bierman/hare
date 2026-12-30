#if !os(watchOS) && !os(tvOS)
import AIElementsSwift
#endif
import Foundation
import SwiftUI

/// Supported playback speed presets exposed by `HareAIAudioPlayer`.
public enum HareAudioPlaybackSpeed: Double, CaseIterable, Sendable, Equatable, Identifiable {
	case x1 = 1.0
	case x1_25 = 1.25
	case x1_5 = 1.5
	case x2 = 2.0

	public var id: Double { rawValue }

	/// Numeric playback rate suitable for `AVPlayer.defaultRate` and `AVPlayer.rate`.
	public var rate: Double { rawValue }

	/// Compact display label (`"1x"`, `"1.25x"`, `"1.5x"`, `"2x"`).
	public var label: String {
		switch self {
		case .x1: "1x"
		case .x1_25: "1.25x"
		case .x1_5: "1.5x"
		case .x2: "2x"
		}
	}

	/// Spoken label for VoiceOver.
	public var accessibilityLabel: String {
		switch self {
		case .x1: "Normal speed"
		case .x1_25: "1.25 times speed"
		case .x1_5: "1.5 times speed"
		case .x2: "2 times speed"
		}
	}

	/// Next playback speed in cycle order, wrapping from `2x` back to `1x`.
	public var next: Self {
		let all = Self.allCases
		guard let index = all.firstIndex(of: self) else { return .x1 }
		return all[(index + 1) % all.count]
	}

	/// Closest preset to an arbitrary host rate; non-finite values fall back to `1x`.
	public static func nearest(to rate: Double) -> Self {
		guard rate.isFinite else { return .x1 }
		return allCases.min { abs($0.rawValue - rate) < abs($1.rawValue - rate) } ?? .x1
	}

	#if !os(watchOS) && !os(tvOS)
	var aiPlaybackSpeed: AIPlaybackSpeed {
		switch self {
		case .x1: .x1
		case .x1_25: .x1_25
		case .x1_5: .x1_5
		case .x2: .x2
		}
	}

	init(_ speed: AIPlaybackSpeed) {
		switch speed {
		case .x1: self = .x1
		case .x1_25: self = .x1_25
		case .x1_5: self = .x1_5
		case .x2: self = .x2
		}
	}
	#endif
}

/// Pure, cross-platform playback timing and sanitization helpers for `HareAIAudioPlayer`.
public enum HareAudioPlaybackMath {
	/// Upper bound (~100 days) preventing integer overflow on absurd host timestamps.
	public static let maximumFormattableSeconds: TimeInterval = 8_640_000

	/// Finite, non-negative seconds clamped to `maximumFormattableSeconds`.
	public static func sanitized(_ seconds: TimeInterval) -> TimeInterval {
		seconds.isFinite ? min(max(0, seconds), maximumFormattableSeconds) : 0
	}

	/// Playback progress in `0...1`; returns `0` when duration is unknown or invalid.
	public static func progress(elapsed: TimeInterval, duration: TimeInterval) -> Double {
		let total = sanitized(duration)
		guard total > 0 else { return 0 }
		return min(1, max(0, sanitized(elapsed) / total))
	}

	/// Returns `true` when playback has reached the end of a known-duration track while paused.
	public static func reachedEnd(
		elapsed: TimeInterval,
		duration: TimeInterval,
		isPaused: Bool,
		tolerance: TimeInterval = 0.15
	) -> Bool {
		let total = sanitized(duration)
		guard isPaused, total > 0 else { return false }
		let safeTolerance = tolerance.isFinite && tolerance >= 0 ? tolerance : 0.15
		return sanitized(elapsed) >= max(0, total - safeTolerance)
	}

	/// Clamps a seek target to `0...duration` (or `>= 0` when duration is unknown).
	public static func clampedSeekTarget(_ target: TimeInterval, duration: TimeInterval) -> TimeInterval {
		let safeTarget = sanitized(target)
		let total = sanitized(duration)
		return total > 0 ? min(safeTarget, total) : safeTarget
	}

	/// Formats seconds as `m:ss` or `h:mm:ss` without locale-sensitive formatters.
	public static func formatClock(_ seconds: TimeInterval) -> String {
		let total = Int(sanitized(seconds).rounded(.down))
		let hours = total / 3_600
		let minutes = (total % 3_600) / 60
		let secs = total % 60
		let paddedSecs = secs < 10 ? "0\(secs)" : "\(secs)"
		if hours > 0 {
			let paddedMinutes = minutes < 10 ? "0\(minutes)" : "\(minutes)"
			return "\(hours):\(paddedMinutes):\(paddedSecs)"
		}
		return "\(minutes):\(paddedSecs)"
	}

	/// Trims a player title, returning `nil` when empty or whitespace-only.
	public static func normalizedTitle(_ title: String?) -> String? {
		guard let trimmed = title?.trimmingCharacters(in: .whitespacesAndNewlines),
			!trimmed.isEmpty
		else {
			return nil
		}
		return trimmed
	}
}

/// Bridges Hare audio attachment playback onto `AIElementsSwift.AIAudioPlayer` with Liquid Glass styling,
/// interactive timeline scrubbing, `1x`–`2x` speed switching, VoiceOver skip actions, and `Equatable` diffing.
public struct HareAIAudioPlayer: View, Equatable {
	private let title: String?
	private let isPlaying: Bool
	private let isLoading: Bool
	private let elapsed: TimeInterval
	private let duration: TimeInterval
	private let speed: HareAudioPlaybackSpeed
	private let skipInterval: TimeInterval
	private let hasSeek: Bool
	private let hasSpeedChange: Bool
	private let onPlayPause: () -> Void
	private let onSeek: ((TimeInterval) -> Void)?
	private let onSpeedChange: ((HareAudioPlaybackSpeed) -> Void)?

	public init(
		title: String? = nil,
		isPlaying: Bool,
		isLoading: Bool = false,
		elapsed: TimeInterval,
		duration: TimeInterval,
		speed: HareAudioPlaybackSpeed = .x1,
		skipInterval: TimeInterval = 15,
		onPlayPause: @escaping () -> Void,
		onSeek: ((TimeInterval) -> Void)? = nil,
		onSpeedChange: ((HareAudioPlaybackSpeed) -> Void)? = nil
	) {
		self.title = HareAudioPlaybackMath.normalizedTitle(title)
		self.isPlaying = isPlaying
		self.isLoading = isLoading
		self.elapsed = HareAudioPlaybackMath.sanitized(elapsed)
		self.duration = HareAudioPlaybackMath.sanitized(duration)
		self.speed = speed
		self.skipInterval = skipInterval.isFinite && skipInterval > 0
			? min(skipInterval, HareAudioPlaybackMath.maximumFormattableSeconds)
			: 15
		self.hasSeek = onSeek != nil
		self.hasSpeedChange = onSpeedChange != nil
		self.onPlayPause = onPlayPause
		self.onSeek = onSeek
		self.onSpeedChange = onSpeedChange
	}

	nonisolated public static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.title == rhs.title
			&& lhs.isPlaying == rhs.isPlaying
			&& lhs.isLoading == rhs.isLoading
			&& lhs.elapsed == rhs.elapsed
			&& lhs.duration == rhs.duration
			&& lhs.speed == rhs.speed
			&& lhs.skipInterval == rhs.skipInterval
			&& lhs.hasSeek == rhs.hasSeek
			&& lhs.hasSpeedChange == rhs.hasSpeedChange
	}

	public var body: some View {
		#if !os(watchOS) && !os(tvOS)
		AIAudioPlayer(
			title: title,
			isPlaying: isPlaying,
			isLoading: isLoading,
			elapsed: elapsed,
			duration: duration,
			speed: speed.aiPlaybackSpeed,
			skipInterval: skipInterval,
			onPlayPause: onPlayPause,
			onSeek: onSeek,
			onSpeedChange: onSpeedChange.map { handler in
				{ newSpeed in handler(HareAudioPlaybackSpeed(newSpeed)) }
			}
		)
		.hareAIElementsTheme()
		#else
		VStack(alignment: .leading, spacing: HareSpacing.xs) {
			HStack(spacing: HareSpacing.sm) {
				Button(action: onPlayPause) {
					Image(systemName: isPlaying ? "pause.circle.fill" : "play.circle.fill")
						.font(HareTypography.title3)
						.foregroundStyle(HareColors.accent)
				}
				.buttonStyle(.plain)
				.disabled(isLoading)
				.accessibilityLabel(isPlaying ? "Pause" : "Play")

				VStack(alignment: .leading, spacing: HareSpacing.xxs) {
					if let title {
						Text(title)
							.font(HareTypography.caption.weight(.medium))
							.lineLimit(1)
					}
					Text(
						duration > 0
							? "\(HareAudioPlaybackMath.formatClock(elapsed)) / \(HareAudioPlaybackMath.formatClock(duration))"
							: HareAudioPlaybackMath.formatClock(elapsed)
					)
					.font(HareTypography.caption2.monospacedDigit())
					.foregroundStyle(.secondary)
				}

				Spacer(minLength: HareSpacing.xs)

				if let onSpeedChange {
					Button(speed.label) {
						onSpeedChange(speed.next)
					}
					.buttonStyle(.plain)
					.font(HareTypography.caption2.weight(.semibold).monospacedDigit())
					.accessibilityLabel("Playback speed")
					.accessibilityValue(speed.accessibilityLabel)
				}
			}

			if duration > 0 {
				ProgressView(value: HareAudioPlaybackMath.progress(elapsed: elapsed, duration: duration))
					.tint(HareColors.accent)
					.accessibilityHidden(true)
			}
		}
		.padding(.horizontal, HareSpacing.sm)
		.padding(.vertical, HareSpacing.xs)
		.hareSurface(.regular, cornerRadius: HareRadius.md)
		.overlay(
			RoundedRectangle(cornerRadius: HareRadius.md, style: .continuous)
				.strokeBorder(HareColors.separator.opacity(0.35))
		)
		#endif
	}
}
