import AVFoundation
import CoreMedia
import HareUI
import Observation
import SwiftUI

/// Native TTS reader using `AVSpeechSynthesizer` for reading assistant replies aloud.
@MainActor
@Observable
final class SpeechReader: NSObject, AVSpeechSynthesizerDelegate {
	private(set) var speakingMessageID: String?
	private let synthesizer = AVSpeechSynthesizer()

	override init() {
		super.init()
		synthesizer.delegate = self
	}

	func toggle(messageID: String, text: String) {
		if speakingMessageID == messageID {
			stop()
			return
		}
		let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
		guard !trimmed.isEmpty else { return }
		synthesizer.stopSpeaking(at: .immediate)
		let utterance = AVSpeechUtterance(string: trimmed)
		speakingMessageID = messageID
		synthesizer.speak(utterance)
	}

	func stop() {
		synthesizer.stopSpeaking(at: .immediate)
		speakingMessageID = nil
	}

	nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
		Task { @MainActor in
			self.speakingMessageID = nil
		}
	}

	nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
		Task { @MainActor in
			self.speakingMessageID = nil
		}
	}
}

/// Compact Liquid Glass bar shown above the composer while an assistant reply is being read aloud.
struct ReadAloudBar: View {
	let onStop: () -> Void
	@Environment(\.accessibilityReduceMotion) private var reduceMotion

	var body: some View {
		HStack(spacing: HareSpacing.sm) {
			Image(systemName: "speaker.wave.2.fill")
				.font(HareTypography.caption)
				.foregroundStyle(HareColors.accent)
				.symbolEffect(.variableColor.iterative, isActive: !reduceMotion)
				.accessibilityHidden(true)
			Text("Reading reply aloud…")
				.font(HareTypography.caption)
				.foregroundStyle(.secondary)
			Spacer()
			Button("Stop", systemImage: "stop.fill", action: onStop)
				.buttonStyle(.borderless)
				.font(HareTypography.caption)
				.accessibilityHint("Stops reading the reply aloud")
		}
		.padding(.horizontal, HareSpacing.md)
		.padding(.vertical, HareSpacing.xs)
		.hareGlassSurface(style: .regular, cornerRadius: HareRadius.lg)
		.overlay(
			RoundedRectangle(cornerRadius: HareRadius.lg, style: .continuous)
				.strokeBorder(HareColors.separator.opacity(0.35))
		)
	}
}

/// Native audio player bar for `audio/*` file parts with live progress tracking and replay support.
struct AudioFilePlayerView: View, Equatable {
	let url: URL
	let title: String?
	@State private var player: AVPlayer?
	@State private var isPlaying = false
	@State private var toggleFeedbackCount = 0

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.url == rhs.url && lhs.title == rhs.title
	}

	var body: some View {
		TimelineView(.animation(minimumInterval: 0.25, paused: !isPlaying)) { _ in
			let timing = playbackTiming()
			VStack(alignment: .leading, spacing: HareSpacing.xs) {
				HStack(spacing: HareSpacing.sm) {
					Button {
						togglePlay()
					} label: {
						Image(systemName: isPlaying && !timing.reachedEnd ? "pause.circle.fill" : "play.circle.fill")
							.font(HareTypography.title3)
							.foregroundStyle(HareColors.accent)
					}
					.buttonStyle(.plain)
					.accessibilityLabel(isPlaying && !timing.reachedEnd ? "Pause audio" : "Play audio")
					.accessibilityHint(isPlaying && !timing.reachedEnd ? "Pauses audio playback" : "Plays the audio attachment")

					VStack(alignment: .leading, spacing: HareSpacing.xxs) {
						Text(title ?? "Audio")
							.font(HareTypography.caption.weight(.medium))
							.lineLimit(1)
						Text(timing.statusLabel)
							.font(HareTypography.caption2.monospacedDigit())
							.foregroundStyle(.secondary)
					}

					Spacer(minLength: HareSpacing.sm)
				}

				if let fraction = timing.fraction {
					ProgressView(value: fraction)
						.tint(HareColors.accent)
						.accessibilityHidden(true)
				}
			}
			.onChange(of: timing.reachedEnd) { _, ended in
				if ended, isPlaying {
					isPlaying = false
				}
			}
		}
		.padding(.horizontal, HareSpacing.sm)
		.padding(.vertical, HareSpacing.xs)
		.hareSurface(.regular, cornerRadius: HareRadius.md)
		.overlay(
			RoundedRectangle(cornerRadius: HareRadius.md, style: .continuous)
				.strokeBorder(HareColors.separator.opacity(0.35))
		)
		.hareSensoryFeedback(.selection, trigger: toggleFeedbackCount)
		.onDisappear {
			player?.pause()
			isPlaying = false
		}
	}

	private struct PlaybackTiming {
		let fraction: Double?
		let statusLabel: String
		let reachedEnd: Bool
	}

	private func playbackTiming() -> PlaybackTiming {
		guard let player else {
			return PlaybackTiming(fraction: nil, statusLabel: "Tap to play", reachedEnd: false)
		}
		let rawCurrent = player.currentTime().seconds
		let rawDuration = player.currentItem?.duration.seconds ?? .nan
		let current = rawCurrent.isFinite && rawCurrent >= 0 ? rawCurrent : 0
		let duration = rawDuration.isFinite && rawDuration > 0 ? rawDuration : nil
		let reachedEnd = duration.map { current >= $0 - 0.15 && player.timeControlStatus == .paused } ?? false
		if let duration {
			let fraction = min(max(current / duration, 0), 1)
			let label = "\(Self.formatClock(current)) / \(Self.formatClock(duration))"
			return PlaybackTiming(fraction: fraction, statusLabel: label, reachedEnd: reachedEnd)
		}
		return PlaybackTiming(
			fraction: nil,
			statusLabel: isPlaying ? "Playing · \(Self.formatClock(current))" : "Tap to play",
			reachedEnd: false
		)
	}

	private static func formatClock(_ seconds: Double) -> String {
		let total = max(0, Int(seconds.rounded(.down)))
		let minutes = total / 60
		let remainder = total % 60
		return remainder < 10 ? "\(minutes):0\(remainder)" : "\(minutes):\(remainder)"
	}

	private func togglePlay() {
		if player == nil {
			player = AVPlayer(url: url)
		}
		guard let player else { return }
		toggleFeedbackCount += 1
		if isPlaying {
			player.pause()
			isPlaying = false
		} else {
			let duration = player.currentItem?.duration.seconds ?? .nan
			let current = player.currentTime().seconds
			if duration.isFinite, duration > 0, current.isFinite, current >= duration - 0.15 {
				player.seek(to: .zero)
			}
			player.play()
			isPlaying = true
		}
	}
}
