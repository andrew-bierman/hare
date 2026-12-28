import AVFoundation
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
		HStack(spacing: 8) {
			Image(systemName: "speaker.wave.2.fill")
				.font(.caption)
				.foregroundStyle(Color.accentColor)
			Text("Reading reply aloud…")
				.font(.caption)
				.foregroundStyle(.secondary)
			Spacer()
			Button("Stop", systemImage: "stop.fill", action: onStop)
				.buttonStyle(.borderless)
				.font(.caption)
		}
		.padding(.horizontal, 12)
		.padding(.vertical, 6)
		.background(.background.secondary, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
		.overlay(
			RoundedRectangle(cornerRadius: 10, style: .continuous)
				.strokeBorder(.separator.opacity(0.3))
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
		HStack(spacing: 10) {
			Button {
				togglePlay()
			} label: {
				Image(systemName: isPlaying ? "pause.circle.fill" : "play.circle.fill")
					.font(.title3)
			}
			.buttonStyle(.plain)
			.accessibilityLabel(isPlaying ? "Pause audio" : "Play audio")

			VStack(alignment: .leading, spacing: 1) {
				Text(title ?? "Audio")
					.font(.caption.weight(.medium))
					.lineLimit(1)
				Text(isPlaying ? "Playing" : "Tap to play")
					.font(.caption2)
					.foregroundStyle(.secondary)
			}

			Spacer(minLength: 8)
		}
		.padding(.horizontal, 10)
		.padding(.vertical, 6)
		.background(.background.secondary, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
		.overlay(
			RoundedRectangle(cornerRadius: 10, style: .continuous)
				.strokeBorder(.separator.opacity(0.35))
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
