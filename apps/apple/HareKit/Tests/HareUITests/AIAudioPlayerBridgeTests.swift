#if !os(watchOS) && !os(tvOS)
import AIElementsSwift
#endif
import Foundation
import Testing
@testable import HareUI

@Suite("HareUI audio player bridge")
struct AIAudioPlayerBridgeTests {
	@Test func playbackSpeedCyclesLabelsAndFindsNearestPreset() {
		#expect(HareAudioPlaybackSpeed.allCases == [.x1, .x1_25, .x1_5, .x2])
		#expect(HareAudioPlaybackSpeed.x1.label == "1x")
		#expect(HareAudioPlaybackSpeed.x1_25.label == "1.25x")
		#expect(HareAudioPlaybackSpeed.x1_5.label == "1.5x")
		#expect(HareAudioPlaybackSpeed.x2.label == "2x")

		#expect(HareAudioPlaybackSpeed.x1.next == .x1_25)
		#expect(HareAudioPlaybackSpeed.x1_25.next == .x1_5)
		#expect(HareAudioPlaybackSpeed.x1_5.next == .x2)
		#expect(HareAudioPlaybackSpeed.x2.next == .x1)

		#expect(HareAudioPlaybackSpeed.nearest(to: .nan) == .x1)
		#expect(HareAudioPlaybackSpeed.nearest(to: .infinity) == .x1)
		#expect(HareAudioPlaybackSpeed.nearest(to: 0.5) == .x1)
		#expect(HareAudioPlaybackSpeed.nearest(to: 1.3) == .x1_25)
		#expect(HareAudioPlaybackSpeed.nearest(to: 1.6) == .x1_5)
		#expect(HareAudioPlaybackSpeed.nearest(to: 3.0) == .x2)
	}

	#if !os(watchOS) && !os(tvOS)
	@Test func playbackSpeedRoundTripsWithAIElementsSwift() {
		for speed in HareAudioPlaybackSpeed.allCases {
			let mapped = speed.aiPlaybackSpeed
			#expect(mapped.rate == speed.rate)
			#expect(mapped.label == speed.label)
			#expect(HareAudioPlaybackSpeed(mapped) == speed)
		}
	}
	#endif

	@Test func audioPlaybackMathSanitizesFormatsAndDetectsEnd() {
		#expect(HareAudioPlaybackMath.sanitized(.nan) == 0)
		#expect(HareAudioPlaybackMath.sanitized(.infinity) == 0)
		#expect(HareAudioPlaybackMath.sanitized(-12) == 0)
		#expect(HareAudioPlaybackMath.sanitized(99_999_999) == HareAudioPlaybackMath.maximumFormattableSeconds)

		#expect(HareAudioPlaybackMath.progress(elapsed: 30, duration: 120) == 0.25)
		#expect(HareAudioPlaybackMath.progress(elapsed: 150, duration: 120) == 1)
		#expect(HareAudioPlaybackMath.progress(elapsed: 10, duration: 0) == 0)
		#expect(HareAudioPlaybackMath.progress(elapsed: 10, duration: .nan) == 0)

		#expect(HareAudioPlaybackMath.reachedEnd(elapsed: 59.9, duration: 60, isPaused: true))
		#expect(!HareAudioPlaybackMath.reachedEnd(elapsed: 59.9, duration: 60, isPaused: false))
		#expect(!HareAudioPlaybackMath.reachedEnd(elapsed: 30, duration: 60, isPaused: true))
		#expect(!HareAudioPlaybackMath.reachedEnd(elapsed: 0, duration: 0, isPaused: true))

		#expect(HareAudioPlaybackMath.clampedSeekTarget(-5, duration: 60) == 0)
		#expect(HareAudioPlaybackMath.clampedSeekTarget(75, duration: 60) == 60)
		#expect(HareAudioPlaybackMath.clampedSeekTarget(25, duration: 0) == 25)
		#expect(HareAudioPlaybackMath.clampedSeekTarget(.nan, duration: 60) == 0)

		#expect(HareAudioPlaybackMath.formatClock(0) == "0:00")
		#expect(HareAudioPlaybackMath.formatClock(5) == "0:05")
		#expect(HareAudioPlaybackMath.formatClock(65) == "1:05")
		#expect(HareAudioPlaybackMath.formatClock(3_725) == "1:02:05")
		#expect(HareAudioPlaybackMath.formatClock(.nan) == "0:00")

		#expect(HareAudioPlaybackMath.normalizedTitle(nil) == nil)
		#expect(HareAudioPlaybackMath.normalizedTitle("   ") == nil)
		#expect(HareAudioPlaybackMath.normalizedTitle("  Voice note.m4a  ") == "Voice note.m4a")
	}

	@MainActor
	@Test func audioPlayerEquatableNormalizesTitleAndNonFiniteTimes() {
		let base = HareAIAudioPlayer(
			title: "  Briefing.mp3 ",
			isPlaying: false,
			elapsed: .nan,
			duration: .infinity,
			speed: .x1,
			onPlayPause: {},
			onSeek: { _ in },
			onSpeedChange: { _ in }
		)
		let equivalent = HareAIAudioPlayer(
			title: "Briefing.mp3",
			isPlaying: false,
			elapsed: -4,
			duration: 0,
			speed: .x1,
			onPlayPause: {},
			onSeek: { _ in },
			onSpeedChange: { _ in }
		)
		let differentSpeed = HareAIAudioPlayer(
			title: "Briefing.mp3",
			isPlaying: false,
			elapsed: 0,
			duration: 0,
			speed: .x1_5,
			onPlayPause: {},
			onSeek: { _ in },
			onSpeedChange: { _ in }
		)
		let withoutSeek = HareAIAudioPlayer(
			title: "Briefing.mp3",
			isPlaying: false,
			elapsed: 0,
			duration: 0,
			speed: .x1,
			onPlayPause: {},
			onSeek: nil,
			onSpeedChange: { _ in }
		)
		#expect(base == equivalent)
		#expect(base != differentSpeed)
		#expect(base != withoutSeek)
	}
}
