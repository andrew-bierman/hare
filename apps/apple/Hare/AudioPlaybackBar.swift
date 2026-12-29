import AVFoundation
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

/// Compact bar shown above the composer while an assistant reply is being read aloud.
struct ReadAloudBar: View {
	let onStop: () -> Void

	var body: some View {
		HStack(spacing: HareSpacing.sm) {
			Image(systemName: "speaker.wave.2.fill")
				.font(HareTypography.caption)
				.foregroundStyle(HareColors.accent)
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
		.background(.background.secondary, in: RoundedRectangle(cornerRadius: HareRadius.md, style: .continuous))
		.overlay(
			RoundedRectangle(cornerRadius: HareRadius.md, style: .continuous)
				.strokeBorder(HareColors.separator.opacity(0.35))
		)
	}
}

/// Native audio player bar for `audio/*` file parts, matching AI Elements `AudioPlayer`.
struct AudioFilePlayerView: View {
	let url: URL
	let title: String?
	@State private var player: AVPlayer?
	@State private var isPlaying = false

	var body: some View {
		HStack(spacing: HareSpacing.sm) {
			Button {
				togglePlay()
			} label: {
				Image(systemName: isPlaying ? "pause.circle.fill" : "play.circle.fill")
					.font(.title3)
			}
			.buttonStyle(.plain)
			.accessibilityLabel(isPlaying ? "Pause audio" : "Play audio")
			.accessibilityHint(isPlaying ? "Pauses audio playback" : "Plays the audio attachment")

			VStack(alignment: .leading, spacing: 1) {
				Text(title ?? "Audio")
					.font(HareTypography.caption.weight(.medium))
					.lineLimit(1)
				Text(isPlaying ? "Playing" : "Tap to play")
					.font(.caption2)
					.foregroundStyle(.secondary)
			}

			Spacer(minLength: HareSpacing.sm)
		}
		.padding(.horizontal, HareSpacing.sm)
		.padding(.vertical, HareSpacing.xs)
		.background(.background.secondary, in: RoundedRectangle(cornerRadius: HareRadius.md, style: .continuous))
		.overlay(
			RoundedRectangle(cornerRadius: HareRadius.md, style: .continuous)
				.strokeBorder(HareColors.separator.opacity(0.35))
		)
		.onDisappear {
			player?.pause()
			isPlaying = false
		}
	}

	private func togglePlay() {
		if player == nil {
			player = AVPlayer(url: url)
		}
		guard let player else { return }
		if isPlaying {
			player.pause()
			isPlaying = false
		} else {
			player.play()
			isPlaying = true
		}
	}
}
