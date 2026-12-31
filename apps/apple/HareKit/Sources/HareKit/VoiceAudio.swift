@preconcurrency import AVFoundation
import Foundation

/// One microphone chunk: PCM16 mono 16 kHz, and its level before encoding.
public struct VoiceChunk: Sendable {
	public let pcm: Data
	public let level: Float

	public init(pcm: Data, level: Float) {
		self.pcm = pcm
		self.level = level
	}
}

/// The audio side of a call (`EngineVoiceAudio` in the app, a fake in tests). One instance per call.
public protocol VoiceAudio: AnyObject, Sendable {
	/// Starts the microphone and the speaker. Chunks arrive in order until `stop`.
	func start() throws -> AsyncStream<VoiceChunk>
	/// Queues speech from the agent, in the format `audio_config` named.
	func play(_ audio: Data, format: VoiceAudioFormat, sampleRate: Int)
	/// Drops queued and playing speech at once (barge-in, `playback_interrupt`).
	func stopPlayback()
	/// Whether agent speech is queued or playing.
	var isPlaying: Bool { get }
	/// Restarts the engine if the system stopped it.
	func resume()
	func stop()
}

extension VoiceAudio {
	public func resume() {}
}

/// Asks for the microphone; false when the person refused it before or now.
public typealias MicrophonePermission = @Sendable () async -> Bool

public enum VoicePermission {
	public static let request: MicrophonePermission = { await AVAudioApplication.requestRecordPermission() }
}

/// `AVAudioEngine` capture and `AVAudioPlayerNode` playback. Voice processing (echo cancellation) is on, and
/// on iOS the session is in voice-chat mode, so the agent's speech from the speaker doesn't reach the
/// microphone and barge-in works without headphones.
public final class EngineVoiceAudio: VoiceAudio, @unchecked Sendable {
	private static let riffHeader: [UInt8] = [0x52, 0x49, 0x46, 0x46]

	private struct ConverterKey: Equatable {
		let sampleRate: Double
		let channelCount: AVAudioChannelCount
		let commonFormat: AVAudioCommonFormat
		let isInterleaved: Bool
	}

	private let engine = AVAudioEngine()
	private let player = AVAudioPlayerNode()
	private let playbackFormat = AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 1)!
	/// Decodes speech off the main thread, in arrival order.
	private let queue = DispatchQueue(label: "hare.voice.playback")
	/// Accessed exclusively on `queue` to reuse CoreAudio resampler state across speech chunks.
	private var cachedConverterKey: ConverterKey?
	private var cachedConverter: AVAudioConverter?
	private let lock = NSLock()
	private var pending = 0
	/// Bumped by `stopPlayback`, so speech decoded or finishing after it is dropped.
	private var generation = 0
	private var isStarted = false
	private var continuation: AsyncStream<VoiceChunk>.Continuation?
	private var observers: [NSObjectProtocol] = []
	/// False in a system call, where CallKit activates and deactivates the session.
	private let activatesSession: Bool

	public init(activatesSession: Bool = true) {
		self.activatesSession = activatesSession
	}

	#if os(iOS)
		/// The session a call runs in, used by the app and by `CallKitCall`.
		static func configureSession() throws {
			try AVAudioSession.sharedInstance().setCategory(
				.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetoothHFP])
		}
	#endif

	public var isPlaying: Bool {
		lock.withLock { pending > 0 }
	}

	public func start() throws -> AsyncStream<VoiceChunk> {
		#if os(iOS)
		if activatesSession {
			try Self.configureSession()
			try AVAudioSession.sharedInstance().setActive(true)
		}
		#endif
		let input = engine.inputNode
		// Some Mac input devices refuse voice processing; a call without echo cancellation still works with
		// headphones, so that isn't fatal.
		try? input.setVoiceProcessingEnabled(true)
		engine.attach(player)
		engine.connect(player, to: engine.mainMixerNode, format: playbackFormat)

		let (stream, continuation) = AsyncStream.makeStream(of: VoiceChunk.self, bufferingPolicy: .bufferingNewest(100))
		self.continuation = continuation
		installTap(continuation)
		engine.prepare()
		try engine.start()
		player.play()
		lock.withLock { isStarted = true }
		installObservers()
		return stream
	}

	private func installTap(_ continuation: AsyncStream<VoiceChunk>.Continuation) {
		let input = engine.inputNode
		let format = input.outputFormat(forBus: 0)
		// An inactive session has no input format, and a tap with none raises.
		guard format.sampleRate > 0, format.channelCount > 0 else { return }
		let capture = CaptureState(resampler: LinearResampler(from: format.sampleRate))
		// About 100 ms per chunk at 48 kHz, as the web client sends.
		input.installTap(onBus: 0, bufferSize: 4_800, format: format) { buffer, _ in
			guard let channel = buffer.floatChannelData?[0] else { return }
			let ptr = UnsafeBufferPointer(start: channel, count: Int(buffer.frameLength))
			continuation.yield(capture.processChunk(ptr))
		}
	}

	public func resume() {
		resumeEngineIfNeeded()
	}

	private func installObservers() {
		let center = NotificationCenter.default
		var tokens: [NSObjectProtocol] = []
		// Recover audio engine after route changes (screen lock, Bluetooth, the car, Duo fold) while call is active.
		tokens.append(
			center.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { [weak self] _ in
				self?.resumeEngineIfNeeded(retap: true)
			}
		)
		#if os(iOS)
		tokens.append(
			center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: nil) { [weak self] note in
				guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
					let type = AVAudioSession.InterruptionType(rawValue: raw)
				else { return }
				if type == .ended {
					self?.resumeEngineIfNeeded()
				}
			}
		)
		#endif
		lock.withLock { observers = tokens }
	}

	/// `retap` after a configuration change: the new microphone, such as a car's, may run at another rate.
	private func resumeEngineIfNeeded(retap: Bool = false) {
		queue.async { [weak self] in
			guard let self else { return }
			let active = self.lock.withLock { self.isStarted }
			guard active else { return }
			#if os(iOS)
			if self.activatesSession { try? AVAudioSession.sharedInstance().setActive(true) }
			#endif
			if !self.engine.isRunning {
				if retap, let continuation = self.continuation {
					self.engine.inputNode.removeTap(onBus: 0)
					self.installTap(continuation)
				}
				try? self.engine.start()
			}
			if !self.player.isPlaying, self.engine.isRunning {
				self.player.play()
			}
		}
	}

	public func play(_ audio: Data, format: VoiceAudioFormat, sampleRate: Int) {
		let generation = lock.withLock {
			pending += 1
			return self.generation
		}
		queue.async { [self] in
			guard let buffer = Self.decode(audio, format: format, sampleRate: sampleRate).flatMap(convert) else {
				finished(generation)
				return
			}
			guard lock.withLock({ generation == self.generation }), engine.isRunning else { return }
			player.scheduleBuffer(buffer) { [weak self] in self?.finished(generation) }
			if !player.isPlaying { player.play() }
		}
	}

	public func stopPlayback() {
		lock.withLock {
			generation += 1
			pending = 0
		}
		player.stop()
		if engine.isRunning { player.play() }
	}

	public func stop() {
		let tokens = lock.withLock {
			isStarted = false
			let current = observers
			observers = []
			return current
		}
		for token in tokens {
			NotificationCenter.default.removeObserver(token)
		}
		stopPlayback()
		// On the queue, so a route change can't put the tap back while it is being removed.
		queue.sync {
			engine.inputNode.removeTap(onBus: 0)
			engine.stop()
			cachedConverter = nil
			cachedConverterKey = nil
			continuation?.finish()
			continuation = nil
		}
		#if os(iOS)
		if activatesSession {
			try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
		}
		#endif
	}

	private func finished(_ generation: Int) {
		lock.withLock {
			if generation == self.generation { pending = max(0, pending - 1) }
		}
	}

	/// pcm16 is read directly; mp3, wav and opus go through `AVAudioFile`, which trusts the file's extension. Speech
	/// from the organization's own provider can be WAV whatever format the call announced, so its header decides.
	static func decode(_ audio: Data, format: VoiceAudioFormat, sampleRate: Int) -> AVAudioPCMBuffer? {
		if format == .pcm16 {
			let count = audio.count / 2
			guard count > 0,
				let pcmFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Double(sampleRate), channels: 1, interleaved: false),
				let buffer = AVAudioPCMBuffer(pcmFormat: pcmFormat, frameCapacity: AVAudioFrameCount(count)),
				let channel = buffer.floatChannelData?[0]
			else { return nil }
			audio.withUnsafeBytes { raw in
				for i in 0..<count {
					channel[i] = Float(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: i * 2, as: Int16.self))) / 32_768
				}
			}
			buffer.frameLength = AVAudioFrameCount(count)
			return buffer
		}
		let container = audio.starts(with: Self.riffHeader) ? VoiceAudioFormat.wav : format
		let url = FileManager.default.temporaryDirectory
			.appending(path: "hare-voice-\(UUID().uuidString).\(container.rawValue)")
		defer { try? FileManager.default.removeItem(at: url) }
		guard (try? audio.write(to: url)) != nil, let file = try? AVAudioFile(forReading: url),
			let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)),
			(try? file.read(into: buffer)) != nil
		else { return nil }
		return buffer
	}

	private func convert(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
		if buffer.format == playbackFormat { return buffer }
		let key = ConverterKey(
			sampleRate: buffer.format.sampleRate,
			channelCount: buffer.format.channelCount,
			commonFormat: buffer.format.commonFormat,
			isInterleaved: buffer.format.isInterleaved
		)
		let converter: AVAudioConverter
		if cachedConverterKey == key, let existing = cachedConverter {
			existing.reset()
			converter = existing
		} else {
			guard let created = AVAudioConverter(from: buffer.format, to: playbackFormat) else { return nil }
			created.downmix = true
			cachedConverterKey = key
			cachedConverter = created
			converter = created
		}
		let capacity = AVAudioFrameCount(Double(buffer.frameLength) * playbackFormat.sampleRate / buffer.format.sampleRate) + 1
		guard let output = AVAudioPCMBuffer(pcmFormat: playbackFormat, frameCapacity: capacity) else { return nil }
		nonisolated(unsafe) var fed = false
		var error: NSError?
		converter.convert(to: output, error: &error) { _, status in
			if fed {
				status.pointee = .endOfStream
				return nil
			}
			fed = true
			status.pointee = .haveData
			return buffer
		}
		return error == nil ? output : nil
	}
}

/// The resampler's state and reusable scratch buffer, touched only by the input tap, which runs serially.
private final class CaptureState: @unchecked Sendable {
	private var resampler: LinearResampler
	private var scratch: [Float] = []

	init(resampler: LinearResampler) {
		self.resampler = resampler
	}

	func processChunk(_ input: UnsafeBufferPointer<Float>) -> VoiceChunk {
		resampler.process(input, into: &scratch)
		let (pcm, level) = LinearResampler.pcm16AndLevel(scratch)
		return VoiceChunk(pcm: pcm, level: level)
	}
}
