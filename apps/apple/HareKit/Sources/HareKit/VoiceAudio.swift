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
	func stop()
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
	private var cachedPCMFormatRate = 0
	private var cachedPCMFormat: AVAudioFormat?
	private let lock = NSLock()
	private var pending = 0
	/// Bumped by `stopPlayback`, so speech decoded or finishing after it is dropped.
	private var generation = 0
	private var isStarted = false
	private var continuation: AsyncStream<VoiceChunk>.Continuation?
	private var observers: [NSObjectProtocol] = []

	public init() {}

	public var isPlaying: Bool {
		lock.withLock { pending > 0 }
	}

	public func start() throws -> AsyncStream<VoiceChunk> {
		#if os(iOS)
		let session = AVAudioSession.sharedInstance()
		try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetoothHFP])
		try session.setActive(true)
		#endif
		let input = engine.inputNode
		// Some Mac input devices refuse voice processing; a call without echo cancellation still works with
		// headphones, so that isn't fatal.
		try? input.setVoiceProcessingEnabled(true)
		let format = input.outputFormat(forBus: 0)
		engine.attach(player)
		engine.connect(player, to: engine.mainMixerNode, format: playbackFormat)

		let (stream, continuation) = AsyncStream.makeStream(of: VoiceChunk.self, bufferingPolicy: .bufferingNewest(100))
		self.continuation = continuation
		let capture = CaptureState(resampler: LinearResampler(from: format.sampleRate))
		// About 100 ms per chunk at 48 kHz, as the web client sends.
		input.installTap(onBus: 0, bufferSize: 4_800, format: format) { buffer, _ in
			guard let channel = buffer.floatChannelData?[0] else { return }
			let ptr = UnsafeBufferPointer(start: channel, count: Int(buffer.frameLength))
			continuation.yield(capture.processChunk(ptr))
		}
		engine.prepare()
		try engine.start()
		player.play()
		lock.withLock { isStarted = true }
		installObservers()
		return stream
	}

	private func installObservers() {
		let center = NotificationCenter.default
		var tokens: [NSObjectProtocol] = []
		// Recover audio engine after route changes (screen lock, Bluetooth, Duo fold) while call is active.
		tokens.append(
			center.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { [weak self] _ in
				self?.resumeEngineIfNeeded()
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

	private func resumeEngineIfNeeded() {
		queue.async { [weak self] in
			guard let self else { return }
			let active = self.lock.withLock { self.isStarted }
			guard active else { return }
			#if os(iOS)
			try? AVAudioSession.sharedInstance().setActive(true)
			#endif
			if !self.engine.isRunning {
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
			guard lock.withLock({ generation == self.generation }) else { return }
			guard let buffer = decodeOnQueue(audio, format: format, sampleRate: sampleRate).flatMap(convert) else {
				finished(generation)
				return
			}
			guard lock.withLock({ generation == self.generation }) else { return }
			guard engine.isRunning else {
				finished(generation)
				return
			}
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
		engine.inputNode.removeTap(onBus: 0)
		engine.stop()
		queue.async { [weak self] in
			self?.cachedConverter = nil
			self?.cachedConverterKey = nil
			self?.cachedPCMFormat = nil
			self?.cachedPCMFormatRate = 0
		}
		continuation?.finish()
		continuation = nil
		#if os(iOS)
		try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
		#endif
	}

	private func finished(_ generation: Int) {
		lock.withLock {
			if generation == self.generation { pending = max(0, pending - 1) }
		}
	}

	private func decodeOnQueue(_ audio: Data, format: VoiceAudioFormat, sampleRate: Int) -> AVAudioPCMBuffer? {
		if format == .pcm16 {
			let pcmFormat: AVAudioFormat
			if cachedPCMFormatRate == sampleRate, let existing = cachedPCMFormat {
				pcmFormat = existing
			} else {
				guard let created = AVAudioFormat(
					commonFormat: .pcmFormatFloat32, sampleRate: Double(sampleRate), channels: 1, interleaved: false
				) else { return nil }
				cachedPCMFormatRate = sampleRate
				cachedPCMFormat = created
				pcmFormat = created
			}
			return Self.decodePCM16(audio, format: pcmFormat)
		}
		return Self.decode(audio, format: format, sampleRate: sampleRate)
	}

	/// pcm16 and uncompressed PCM16 WAV are decoded directly in memory without temp files; compressed WAV,
	/// mp3 and opus fall back to `AVAudioFile`, which trusts the file's extension. Speech from the
	/// organization's own provider can be WAV whatever format the call announced, so its header decides.
	static func decode(_ audio: Data, format: VoiceAudioFormat, sampleRate: Int) -> AVAudioPCMBuffer? {
		if format == .pcm16 {
			guard let pcmFormat = AVAudioFormat(
				commonFormat: .pcmFormatFloat32, sampleRate: Double(sampleRate), channels: 1, interleaved: false
			) else { return nil }
			return decodePCM16(audio, format: pcmFormat)
		}
		let isRIFF = audio.starts(with: Self.riffHeader)
		if isRIFF, let decoded = decodePCM16WAV(audio) {
			return decoded
		}
		let container = isRIFF ? VoiceAudioFormat.wav : format
		let url = FileManager.default.temporaryDirectory
			.appending(path: "hare-voice-\(UUID().uuidString).\(container.rawValue)")
		defer { try? FileManager.default.removeItem(at: url) }
		guard (try? audio.write(to: url)) != nil, let file = try? AVAudioFile(forReading: url),
			let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)),
			(try? file.read(into: buffer)) != nil
		else { return nil }
		return buffer
	}

	private static func decodePCM16(_ audio: Data, format pcmFormat: AVAudioFormat) -> AVAudioPCMBuffer? {
		let count = audio.count / 2
		guard count > 0,
			let buffer = AVAudioPCMBuffer(pcmFormat: pcmFormat, frameCapacity: AVAudioFrameCount(count)),
			let channel = buffer.floatChannelData?[0]
		else { return nil }
		let scale: Float = 1.0 / 32_768.0
		audio.withUnsafeBytes { raw in
			for i in 0..<count {
				channel[i] = Float(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: i &* 2, as: Int16.self))) * scale
			}
		}
		buffer.frameLength = AVAudioFrameCount(count)
		return buffer
	}

	/// Decodes uncompressed PCM16 RIFF/WAVE audio directly in memory, skipping temp-file disk I/O and `AVAudioFile`.
	/// Returns `nil` for compressed/non-16-bit/malformed WAV so callers fall back to `AVAudioFile`.
	private static func decodePCM16WAV(_ audio: Data) -> AVAudioPCMBuffer? {
		let total = audio.count
		guard total >= 44 else { return nil }
		return audio.withUnsafeBytes { raw -> AVAudioPCMBuffer? in
			guard raw[0] == 0x52, raw[1] == 0x49, raw[2] == 0x46, raw[3] == 0x46, // "RIFF"
				raw[8] == 0x57, raw[9] == 0x41, raw[10] == 0x56, raw[11] == 0x45 // "WAVE"
			else { return nil }

			var channels = 0
			var sampleRate = 0
			var foundFmt = false
			var dataOffset = 0
			var dataLength = 0
			var foundData = false

			var offset = 12
			while offset + 8 <= total {
				let c0 = raw[offset]
				let c1 = raw[offset &+ 1]
				let c2 = raw[offset &+ 2]
				let c3 = raw[offset &+ 3]
				let chunkSize = Int(UInt32(littleEndian: raw.loadUnaligned(fromByteOffset: offset &+ 4, as: UInt32.self)))
				let payloadStart = offset &+ 8
				guard chunkSize >= 0, chunkSize <= total - payloadStart else { return nil }

				if c0 == 0x66, c1 == 0x6D, c2 == 0x74, c3 == 0x20 { // "fmt "
					guard chunkSize >= 16 else { return nil }
					let audioFormat = UInt16(littleEndian: raw.loadUnaligned(fromByteOffset: payloadStart, as: UInt16.self))
					let numChannels = UInt16(littleEndian: raw.loadUnaligned(fromByteOffset: payloadStart &+ 2, as: UInt16.self))
					let rate = UInt32(littleEndian: raw.loadUnaligned(fromByteOffset: payloadStart &+ 4, as: UInt32.self))
					let bitsPerSample = UInt16(littleEndian: raw.loadUnaligned(fromByteOffset: payloadStart &+ 14, as: UInt16.self))
					guard audioFormat == 1, bitsPerSample == 16, numChannels >= 1, numChannels <= 8, rate > 0 else {
						return nil
					}
					channels = Int(numChannels)
					sampleRate = Int(rate)
					foundFmt = true
					if foundData { break }
				} else if c0 == 0x64, c1 == 0x61, c2 == 0x74, c3 == 0x61 { // "data"
					dataOffset = payloadStart
					dataLength = chunkSize
					foundData = true
					if foundFmt { break }
				}

				let padded = chunkSize + (chunkSize & 1)
				if padded > total - payloadStart { break }
				offset = payloadStart + padded
			}

			guard foundFmt, foundData else { return nil }
			let bytesPerFrame = channels * 2
			let frameCount = dataLength / bytesPerFrame
			guard frameCount > 0,
				let pcmFormat = AVAudioFormat(
					commonFormat: .pcmFormatFloat32,
					sampleRate: Double(sampleRate),
					channels: AVAudioChannelCount(channels),
					interleaved: false
				),
				let buffer = AVAudioPCMBuffer(pcmFormat: pcmFormat, frameCapacity: AVAudioFrameCount(frameCount)),
				let channelData = buffer.floatChannelData
			else { return nil }

			let scale: Float = 1.0 / 32_768.0
			if channels == 1 {
				let dst = channelData[0]
				for i in 0..<frameCount {
					let sample = Int16(littleEndian: raw.loadUnaligned(fromByteOffset: dataOffset &+ i &* 2, as: Int16.self))
					dst[i] = Float(sample) * scale
				}
			} else {
				for frame in 0..<frameCount {
					let frameBase = dataOffset &+ frame &* bytesPerFrame
					for ch in 0..<channels {
						let sample = Int16(littleEndian: raw.loadUnaligned(fromByteOffset: frameBase &+ ch &* 2, as: Int16.self))
						channelData[ch][frame] = Float(sample) * scale
					}
				}
			}
			buffer.frameLength = AVAudioFrameCount(frameCount)
			return buffer
		}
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
