import Foundation

/// Resamples mono float audio to the voice protocol's 16 kHz by linear interpolation, as the web client's
/// capture worklet does (nearest-sample picking aliases sibilants). It keeps its place across chunks, so a
/// stream resampled chunk by chunk equals the same stream resampled whole.
public struct LinearResampler: Sendable {
	public static let targetRate = 16_000.0

	/// Input samples per output sample.
	private let step: Double
	/// Where the next output sample falls, in input samples from the start of the next chunk; -1 is the
	/// previous chunk's last sample.
	private var position = 0.0
	private var previous: Float?

	public init(from sourceRate: Double, to targetRate: Double = Self.targetRate) {
		step = sourceRate / targetRate
	}

	public mutating func process(_ input: [Float]) -> [Float] {
		var output: [Float] = []
		input.withUnsafeBufferPointer { process($0, into: &output) }
		return output
	}

	/// Resamples directly from an audio buffer pointer into a reusable scratch buffer, avoiding
	/// intermediate input/output heap allocations on the real-time CoreAudio capture callback.
	public mutating func process(_ input: UnsafeBufferPointer<Float>, into output: inout [Float]) {
		output.removeAll(keepingCapacity: true)
		let count = input.count
		guard count > 0 else { return }
		if step == 1.0 && position == 0.0 {
			output.append(contentsOf: input)
			previous = input[count - 1]
			return
		}
		let expected = Int(Double(count) / step) + 1
		if output.capacity < expected { output.reserveCapacity(expected) }
		let prev = previous ?? input[0]
		while true {
			let index = position < 0 ? -1 : Int(position)
			guard index + 1 < count else { break }
			let a = index < 0 ? prev : input[index]
			let b = input[index + 1]
			output.append(a + (b - a) * Float(position - Double(index)))
			position += step
		}
		position -= Double(count)
		previous = input[count - 1]
	}

	/// Float samples in -1...1 as little-endian PCM16, the frames the agent's transcriber reads.
	public static func pcm16(_ samples: [Float]) -> Data {
		pcm16AndLevel(samples).pcm
	}

	/// Encodes little-endian PCM16 and computes RMS level in a single pass without per-sample `Data.append`.
	public static func pcm16AndLevel(_ samples: [Float]) -> (pcm: Data, level: Float) {
		let count = samples.count
		guard count > 0 else { return (Data(), 0) }
		var data = Data(count: count * 2)
		var sumSquares: Float = 0
		let scale = Float(Int16.max)
		samples.withUnsafeBufferPointer { src in
			guard let srcBase = src.baseAddress else { return }
			data.withUnsafeMutableBytes { raw in
				guard let dstBase = raw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
				for i in 0..<count {
					let sample = srcBase[i]
					sumSquares += sample * sample
					let clamped = sample < -1 ? -1 : (sample > 1 ? 1 : sample)
					let bits = UInt16(bitPattern: Int16(clamped * scale))
					let offset = i &* 2
					dstBase[offset] = UInt8(truncatingIfNeeded: bits)
					dstBase[offset &+ 1] = UInt8(truncatingIfNeeded: bits >> 8)
				}
			}
		}
		return (data, (sumSquares / Float(count)).squareRoot())
	}

	/// Root mean square level, 0...1.
	public static func level(_ samples: [Float]) -> Float {
		let count = samples.count
		guard count > 0 else { return 0 }
		var sumSquares: Float = 0
		samples.withUnsafeBufferPointer { src in
			guard let base = src.baseAddress else { return }
			for i in 0..<count {
				let sample = base[i]
				sumSquares += sample * sample
			}
		}
		return (sumSquares / Float(count)).squareRoot()
	}
}

/// Turns microphone levels into the protocol's speech events, with the web client's defaults: speech starts
/// above 0.04 RMS and ends after 0.5 s below it. Automatic barge-in while the agent is speaking is off by
/// default (`allowBargeIn = false`) so speaker bleed and ambient noise do not interrupt replies.
public struct SpeechDetector: Sendable {
	public enum Event: Equatable, Sendable {
		case startOfSpeech, endOfSpeech, interrupt
	}

	public var silenceThreshold: Float = 0.04
	public var silenceDuration: TimeInterval = 0.5
	public var interruptThreshold: Float = 0.05
	public var interruptChunks = 2
	public var allowBargeIn: Bool

	public private(set) var isSpeaking = false
	private var silentSince: TimeInterval?
	private var loudChunks = 0

	public init(allowBargeIn: Bool = false) {
		self.allowBargeIn = allowBargeIn
	}

	/// One chunk's level at time `now` (seconds), with whether the agent's speech is playing.
	public mutating func process(level: Float, playing: Bool, now: TimeInterval) -> [Event] {
		if playing, !allowBargeIn {
			loudChunks = 0
			silentSince = nil
			isSpeaking = false
			return []
		}
		var events: [Event] = []
		if playing, level > interruptThreshold {
			loudChunks += 1
			if loudChunks >= interruptChunks {
				loudChunks = 0
				events.append(.interrupt)
			}
		} else {
			loudChunks = 0
		}
		if level > silenceThreshold {
			silentSince = nil
			if !isSpeaking {
				isSpeaking = true
				events.append(.startOfSpeech)
			}
		} else if isSpeaking {
			let since = silentSince ?? now
			silentSince = since
			if now - since >= silenceDuration {
				isSpeaking = false
				silentSince = nil
				events.append(.endOfSpeech)
			}
		}
		return events
	}

	/// Forgets speech in progress (mute, call end). True when speech was in progress.
	public mutating func reset() -> Bool {
		defer {
			isSpeaking = false
			silentSince = nil
			loudChunks = 0
		}
		return isSpeaking
	}
}
