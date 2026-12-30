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

/// Native Liquid Glass audio player for `audio/*` file parts with interactive scrubbing,
/// `1x`–`2x` playback speed control, VoiceOver ±15s skip, and replay support.
struct AudioFilePlayerView: View, Equatable {
	let url: URL
	let title: String?
	@State private var player: AVPlayer?
	@State private var isPlaying = false
	@State private var speed: HareAudioPlaybackSpeed = .x1
	@State private var pendingSeekTime: TimeInterval?

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.url == rhs.url && lhs.title == rhs.title
	}

	var body: some View {
		TimelineView(.animation(minimumInterval: 0.25, paused: !isPlaying)) { _ in
			let timing = playbackTiming()
			HareAIAudioPlayer(
				title: HareAudioPlaybackMath.normalizedTitle(title) ?? "Audio",
				isPlaying: isPlaying && !timing.reachedEnd,
				elapsed: timing.elapsed,
				duration: timing.duration,
				speed: speed,
				onPlayPause: togglePlay,
				onSeek: { target in
					seek(to: target, duration: timing.duration)
				},
				onSpeedChange: updateSpeed
			)
			.equatable()
			.onChange(of: timing.reachedEnd) { _, ended in
				if ended, isPlaying {
					isPlaying = false
				}
			}
		}
		.onChange(of: url) { _, _ in
			player?.pause()
			player = nil
			isPlaying = false
			pendingSeekTime = nil
		}
		.onDisappear {
			player?.pause()
			isPlaying = false
		}
	}

	private struct PlaybackTiming {
		let elapsed: TimeInterval
		let duration: TimeInterval
		let reachedEnd: Bool
	}

	private func playbackTiming() -> PlaybackTiming {
		guard let player else {
			return PlaybackTiming(elapsed: pendingSeekTime ?? 0, duration: 0, reachedEnd: false)
		}
		let current = pendingSeekTime ?? HareAudioPlaybackMath.sanitized(player.currentTime().seconds)
		let duration = HareAudioPlaybackMath.sanitized(player.currentItem?.duration.seconds ?? .nan)
		let reachedEnd = HareAudioPlaybackMath.reachedEnd(
			elapsed: current,
			duration: duration,
			isPaused: player.timeControlStatus == .paused
		)
		return PlaybackTiming(elapsed: current, duration: duration, reachedEnd: reachedEnd)
	}

	private func togglePlay() {
		if player == nil {
			player = AVPlayer(url: url)
		}
		guard let player else { return }
		pendingSeekTime = nil
		if isPlaying {
			player.pause()
			isPlaying = false
		} else {
			let duration = HareAudioPlaybackMath.sanitized(player.currentItem?.duration.seconds ?? .nan)
			let current = HareAudioPlaybackMath.sanitized(player.currentTime().seconds)
			if HareAudioPlaybackMath.reachedEnd(elapsed: current, duration: duration, isPaused: true) {
				player.seek(to: .zero)
			}
			player.defaultRate = Float(speed.rate)
			player.play()
			isPlaying = true
		}
	}

	private func seek(to target: TimeInterval, duration: TimeInterval) {
		if player == nil {
			player = AVPlayer(url: url)
		}
		guard let player else { return }
		let clamped = HareAudioPlaybackMath.clampedSeekTarget(target, duration: duration)
		pendingSeekTime = isPlaying ? nil : clamped
		player.seek(
			to: CMTime(seconds: clamped, preferredTimescale: 600),
			toleranceBefore: .zero,
			toleranceAfter: .zero
		)
	}

	private func updateSpeed(_ newSpeed: HareAudioPlaybackSpeed) {
		speed = newSpeed
		player?.defaultRate = Float(newSpeed.rate)
		if isPlaying {
			player?.rate = Float(newSpeed.rate)
		}
	}
}
