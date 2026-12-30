import Foundation
import Testing

@testable import HareKit

/// A voice socket the test drives: it records what the session sends and delivers what the test pushes.
final class FakeVoiceSocket: VoiceSocket, @unchecked Sendable {
	private let lock = NSLock()
	private var sent: [VoiceFrame] = []
	private var inbox: [VoiceFrame] = []
	private var waiter: CheckedContinuation<VoiceFrame, any Error>?
	private var closed = false

	func send(_ frame: VoiceFrame) {
		lock.withLock { sent.append(frame) }
	}

	func receive() async throws -> VoiceFrame {
		try await withCheckedThrowingContinuation { continuation in
			lock.withLock {
				if !inbox.isEmpty {
					continuation.resume(returning: inbox.removeFirst())
				} else if closed {
					continuation.resume(throwing: URLError(.networkConnectionLost))
				} else {
					waiter = continuation
				}
			}
		}
	}

	func close() {
		lock.withLock {
			closed = true
			waiter?.resume(throwing: URLError(.networkConnectionLost))
			waiter = nil
		}
	}

	func push(_ frame: VoiceFrame) {
		lock.withLock {
			if let waiter {
				self.waiter = nil
				waiter.resume(returning: frame)
			} else {
				inbox.append(frame)
			}
		}
	}

	func push(_ json: JSONValue) {
		push(.text(json.jsonString))
	}

	/// The JSON frames sent, in order.
	var json: [JSONValue] {
		lock.withLock { sent }.compactMap { if case .text(let text) = $0 { JSONValue.parse(text) } else { nil } }
	}

	var audioFrames: Int {
		lock.withLock { sent }.filter { if case .data = $0 { true } else { false } }.count
	}

	var isClosed: Bool {
		lock.withLock { closed }
	}
}

/// Records what the session asks of the speaker and feeds it microphone chunks.
final class FakeAudio: VoiceAudio, @unchecked Sendable {
	private let lock = NSLock()
	private let stream: AsyncStream<VoiceChunk>
	private let continuation: AsyncStream<VoiceChunk>.Continuation
	private var playing = false
	private(set) var played: [(Data, VoiceAudioFormat, Int)] = []
	private(set) var playbackStops = 0

	init() {
		(stream, continuation) = AsyncStream.makeStream(of: VoiceChunk.self)
	}

	func start() throws -> AsyncStream<VoiceChunk> { stream }

	func play(_ audio: Data, format: VoiceAudioFormat, sampleRate: Int) {
		lock.withLock {
			played.append((audio, format, sampleRate))
			playing = true
		}
	}

	func stopPlayback() {
		lock.withLock {
			playbackStops += 1
			playing = false
		}
	}

	var isPlaying: Bool { lock.withLock { playing } }

	func stop() { continuation.finish() }

	func speak(level: Float) {
		continuation.yield(VoiceChunk(pcm: Data(count: 3_200), level: level))
	}
}

struct VoiceSignalTests {
	/// 48 kHz → 16 kHz keeps every third sample, so a sine comes out as the same sine at 16 kHz.
	@Test func resamples48kTo16k() {
		let input = (0..<4_800).map { Float(sin(2 * Double.pi * 440 * Double($0) / 48_000)) }
		var resampler = LinearResampler(from: 48_000)
		let output = resampler.process(input)
		#expect(output.count == 1_600)
		for (k, sample) in output.enumerated() {
			#expect(abs(sample - Float(sin(2 * Double.pi * 440 * Double(k) / 16_000))) < 1e-5)
		}
	}

	/// Chunk boundaries don't drop or repeat samples, even when the rate doesn't divide evenly.
	@Test(arguments: [48_000.0, 44_100.0])
	func chunkedEqualsWhole(rate: Double) {
		let input = (0..<9_000).map { Float(sin(Double($0) / 7)) }
		var whole = LinearResampler(from: rate)
		var chunked = LinearResampler(from: rate)
		var pieces: [Float] = []
		var start = 0
		for size in [1, 128, 997, 4_096, 9_000] where start < input.count {
			let end = min(start + size, input.count)
			pieces += chunked.process(Array(input[start..<end]))
			start = end
		}
		let expected = whole.process(input)
		#expect(pieces.count == expected.count)
		#expect(zip(pieces, expected).allSatisfy { abs($0 - $1) < 1e-5 })
	}

	@Test func encodesLittleEndianPCM16() {
		#expect(LinearResampler.pcm16([0, 1, -1, 2]) == Data([0x00, 0x00, 0xFF, 0x7F, 0x01, 0x80, 0xFF, 0x7F]))
	}

	@Test func detectsSpeechAndIgnoresPlaybackByDefault() {
		var detector = SpeechDetector()
		#expect(detector.process(level: 0.1, playing: false, now: 0) == [.startOfSpeech])
		#expect(detector.process(level: 0.0, playing: false, now: 0.1) == [])
		#expect(detector.process(level: 0.0, playing: false, now: 0.6) == [.endOfSpeech])
		// Default allowBargeIn = false prevents speaker bleed / noise from interrupting replies.
		#expect(detector.process(level: 0.1, playing: true, now: 1) == [])
		#expect(detector.process(level: 0.1, playing: true, now: 1.1) == [])
	}

	@Test func detectsSpeechAndBargeInWhenEnabled() {
		var detector = SpeechDetector(allowBargeIn: true)
		#expect(detector.process(level: 0.1, playing: false, now: 0) == [.startOfSpeech])
		#expect(detector.process(level: 0.0, playing: false, now: 0.1) == [])
		#expect(detector.process(level: 0.0, playing: false, now: 0.6) == [.endOfSpeech])
		#expect(detector.process(level: 0.1, playing: true, now: 1) == [.startOfSpeech])
		#expect(detector.process(level: 0.1, playing: true, now: 1.1) == [.interrupt])
	}
}

/// Replays the voice call recorded from a real HareChat (`apps/agents/test/fixtures/protocol/voice.json`).
struct VoiceFixtureTests {
	let frames: [JSONValue]

	init() throws {
		frames = try ProtocolFixtureTests.fixture("voice")["frames"]?.array ?? []
	}

	func frames(_ dir: String) -> [JSONValue] {
		frames.filter { $0["dir"]?.string == dir }.compactMap { $0["frame"] }
	}

	/// What the app sends is what the recorded client sent.
	@Test func clientFramesMatch() {
		let messages: [VoiceClientMessage] = [
			.hello, .startCall(preferredFormat: .pcm16), .startOfSpeech, .endOfSpeech, .interrupt, .endCall,
		]
		#expect(frames("out") == messages.map(\.json))
	}

	/// Every voice frame the agent sent decodes to a case the app handles.
	@Test func serverFramesDecode() throws {
		let voice = frames("in").filter { VoiceServerMessage.voiceTypes.contains($0["type"]?.string ?? "") }
		#expect(!voice.isEmpty)
		for frame in voice {
			let message = try #require(VoiceServerMessage(frame.jsonString))
			let informational = ["metrics", "turn_metrics", "diagnostic"].contains(frame["type"]?.string ?? "")
			if case .other = message { #expect(informational, "\(frame.jsonString)") }
		}
	}

	/// The recorded call builds the transcript the agent heard and spoke.
	@MainActor
	@Test func transcriptFromRecordedCall() throws {
		let session = VoiceSession(connector: { FakeVoiceSocket() })
		for frame in frames("in") {
			if let message = VoiceServerMessage(frame.jsonString) { session.handle(message) }
		}
		#expect(session.transcript.map(\.role) == [.user, .assistant])
		#expect(session.transcript.first?.text == "hello there")
		#expect(session.transcript.last?.text.isEmpty == false)
		#expect(session.status == .idle)
	}
}

struct VoiceAudioDecodeTests {
	/// A provider's WAV speech plays in a call that announced mp3.
	@Test func wavIsRecognizedWhateverTheCallAnnounced() throws {
		func le<T: FixedWidthInteger>(_ value: T) -> Data { withUnsafeBytes(of: value.littleEndian) { Data($0) } }
		let samples = Data(count: 4_800)
		var wav = Data("RIFF".utf8) + le(UInt32(36 + samples.count)) + Data("WAVEfmt ".utf8) + le(UInt32(16))
		wav += le(UInt16(1)) + le(UInt16(1)) + le(UInt32(24_000)) + le(UInt32(48_000)) + le(UInt16(2)) + le(UInt16(16))
		wav += Data("data".utf8) + le(UInt32(samples.count)) + samples
		let buffer = try #require(EngineVoiceAudio.decode(wav, format: .mp3, sampleRate: 16_000))
		#expect(buffer.frameLength == 2_400)
		#expect(buffer.format.sampleRate == 24_000)
	}

	@Test func resamplerScratchBufferAndSinglePassPCM16MatchDirectEncoding() {
		let input: [Float] = (0..<480).map { Float(sin(Double($0) * 0.1)) }
		var direct = LinearResampler(from: 48_000)
		let resampled = direct.process(input)

		var buffered = LinearResampler(from: 48_000)
		var scratch: [Float] = []
		input.withUnsafeBufferPointer { buffered.process($0, into: &scratch) }
		#expect(scratch == resampled)

		let (pcm, level) = LinearResampler.pcm16AndLevel(scratch)
		#expect(pcm == LinearResampler.pcm16(resampled))
		#expect(abs(level - LinearResampler.level(resampled)) < 0.0001)
		#expect(LinearResampler.pcm16AndLevel([]).pcm.isEmpty)
		#expect(LinearResampler.pcm16AndLevel([]).level == 0)
	}

	@Test func voiceClientMessageEncodedJSONMatchesJSONString() {
		let cases: [VoiceClientMessage] = [
			.hello,
			.startCall(preferredFormat: nil),
			.startCall(preferredFormat: .mp3),
			.startCall(preferredFormat: .pcm16),
			.startCall(preferredFormat: .wav),
			.startCall(preferredFormat: .opus),
			.endCall,
			.startOfSpeech,
			.endOfSpeech,
			.interrupt,
			.textMessage("Hello \"world\"\nline 2"),
		]
		for message in cases {
			#expect(message.encodedJSON == message.json.jsonString)
		}
	}

	@Test func inMemoryPCM16WAVDecodesStereoWithOddPaddedChunk() throws {
		func le<T: FixedWidthInteger>(_ value: T) -> Data { withUnsafeBytes(of: value.littleEndian) { Data($0) } }
		// 2 stereo frames: frame 0 = (16384, -16384), frame 1 = (32767, 0)
		let samples = le(Int16(16_384)) + le(Int16(-16_384)) + le(Int16(32_767)) + le(Int16(0))
		// Odd-sized JUNK chunk (3 bytes + 1 pad byte per RIFF spec) before fmt and data
		let junk = Data("JUNK".utf8) + le(UInt32(3)) + Data([0xAA, 0xBB, 0xCC, 0x00])
		let fmt = Data("fmt ".utf8) + le(UInt32(16))
			+ le(UInt16(1)) + le(UInt16(2)) + le(UInt32(24_000)) + le(UInt32(96_000)) + le(UInt16(4)) + le(UInt16(16))
		let dataChunk = Data("data".utf8) + le(UInt32(samples.count)) + samples
		let payload = Data("WAVE".utf8) + junk + fmt + dataChunk
		let wav = Data("RIFF".utf8) + le(UInt32(payload.count)) + payload

		let buffer = try #require(EngineVoiceAudio.decode(wav, format: .wav, sampleRate: 16_000))
		#expect(buffer.frameLength == 2)
		#expect(buffer.format.channelCount == 2)
		#expect(buffer.format.sampleRate == 24_000)
		let ch = try #require(buffer.floatChannelData)
		#expect(abs(ch[0][0] - 0.5) < 1e-5)
		#expect(abs(ch[1][0] - (-0.5)) < 1e-5)
		#expect(abs(ch[0][1] - (32_767.0 / 32_768.0)) < 1e-5)
		#expect(ch[1][1] == 0)
	}

	@Test func playReleasesPendingCountWhenEngineIsNotRunning() async {
		let audio = EngineVoiceAudio()
		let pcm = Data(repeating: 0, count: 640)
		audio.play(pcm, format: .pcm16, sampleRate: 16_000)
		await eventually { !audio.isPlaying }
		#expect(!audio.isPlaying)
	}

	@Test func resampler16kPassThroughPreservesSamples() {
		let chunk1: [Float] = [0.0, 0.25, -0.5, 0.75]
		let chunk2: [Float] = [-1.0, 0.125, 0.5]
		var resampler = LinearResampler(from: 16_000)
		#expect(resampler.process(chunk1) == chunk1)
		#expect(resampler.process(chunk2) == chunk2)
	}

	@Test func voiceServerMessageDirectParseMatchesJSONValueParityAndStrictTypes() throws {
		#expect(VoiceServerMessage("") == nil)
		#expect(VoiceServerMessage("not json") == nil)
		#expect(VoiceServerMessage("[]") == nil)
		#expect(VoiceServerMessage(#"{"no_type":1}"#) == nil)

		let samples = [
			#"{"type":"welcome","protocol_version":1}"#,
			#"{"type":"welcome","protocol_version":true}"#,
			#"{"type":"welcome","protocol_version":1e30}"#,
			#"{"type":"status","status":"listening"}"#,
			#"{"type":"status","status":"unknown_status"}"#,
			#"{"type":"audio_config","format":"pcm16","sampleRate":24000}"#,
			#"{"type":"audio_config","format":"opus","sampleRate":true}"#,
			#"{"type":"transcript","role":"user","text":"hi"}"#,
			#"{"type":"transcript","role":"user","text":"hi","late":true}"#,
			#"{"type":"transcript","role":"user","text":"hi","late":1}"#,
			#"{"type":"transcript_start","role":"assistant"}"#,
			#"{"type":"transcript_delta","text":"chunk"}"#,
			#"{"type":"transcript_end","text":"done"}"#,
			#"{"type":"transcript_interim","text":"par"}"#,
			#"{"type":"playback_interrupt"}"#,
			#"{"type":"completion_outcome","code":"ok","partialOutput":true}"#,
			#"{"type":"completion_outcome","code":"ok","partialOutput":1}"#,
			#"{"type":"error","message":"boom","retryable":true}"#,
			#"{"type":"error","message":"boom","retryable":1}"#,
			#"{"type":"cf_agent_chat_messages","messages":[{"id":"m1","parts":[{"type":"text","text":"big"}]}]}"#,
		]
		for text in samples {
			let direct = try #require(VoiceServerMessage(text))
			let parsed = try #require(JSONValue.parse(text))
			let type = try #require(parsed["type"]?.string)
			let viaJSONValue = VoiceServerMessage(type: type, frame: parsed)
			#expect(direct == viaJSONValue, "Mismatch for: \(text)")
		}
		// Strict boolean/int distinction: numeric 1 is not bool true, bool true is not int 1.
		#expect(VoiceServerMessage(#"{"type":"welcome","protocol_version":true}"#) == .welcome(protocolVersion: 0))
		#expect(VoiceServerMessage(#"{"type":"error","message":"boom","retryable":1}"#) == .error(message: "boom", retryable: false))
		#expect(VoiceServerMessage(#"{"type":"transcript","role":"user","text":"hi","late":1}"#) == .transcript(role: .user, text: "hi"))
		#expect(VoiceServerMessage(#"{"type":"cf_agent_chat_messages","messages":[]}"#) == .other(type: "cf_agent_chat_messages"))
	}
}

@MainActor
struct VoiceSessionTests {
	let socket = FakeVoiceSocket()
	let audio = FakeAudio()

	/// Starts a call and waits until the agent has answered it.
	func inCall(allowBargeIn: Bool = false) async -> (VoiceSession, Task<Void, Never>) {
		let socket = socket
		let audio = audio
		let session = VoiceSession(
			connector: { socket }, makeAudio: { audio }, permission: { true }, clock: { 0 },
			allowBargeIn: allowBargeIn
		)
		let task = Task { await session.call() }
		socket.push(["type": "welcome", "protocol_version": 1])
		socket.push(["type": "status", "status": "idle"])
		socket.push(["type": "audio_config", "format": "pcm16", "sampleRate": 24_000])
		socket.push(["type": "status", "status": "listening"])
		await eventually { session.phase == .inCall && session.status == .listening }
		return (session, task)
	}

	@Test func startsWithHelloAndStartCall() async {
		let (session, task) = await inCall()
		#expect(Array(socket.json.prefix(2)) == [VoiceClientMessage.hello.json, VoiceClientMessage.startCall(preferredFormat: .pcm16).json])
		session.hangUp()
		await task.value
		#expect(socket.json.last == VoiceClientMessage.endCall.json)
		#expect(socket.isClosed)
		#expect(session.phase == .idle)
		#expect(session.errorText == nil)
	}

	@Test func playsSpeechInTheConfiguredFormat() async {
		let (session, task) = await inCall()
		socket.push(.data(Data([1, 2, 3, 4])))
		await eventually { !audio.played.isEmpty }
		#expect(audio.played.first?.1 == .pcm16)
		#expect(audio.played.first?.2 == 24_000)
		session.hangUp()
		await task.value
	}

	@Test func playbackInterruptStopsPlayback() async {
		let (session, task) = await inCall()
		socket.push(.data(Data([1, 2])))
		await eventually { audio.isPlaying }
		socket.push(["type": "playback_interrupt"])
		await eventually { !audio.isPlaying }
		#expect(audio.playbackStops == 1)
		session.hangUp()
		await task.value
	}

	@Test func speakingOverTheAgentDoesNotInterruptByDefault() async {
		let (session, task) = await inCall()
		socket.push(.data(Data([1, 2])))
		await eventually { audio.isPlaying }
		audio.speak(level: 0.2)
		audio.speak(level: 0.2)
		try? await Task.sleep(for: .milliseconds(50))
		#expect(audio.isPlaying)
		#expect(!socket.json.contains(VoiceClientMessage.interrupt.json))
		#expect(socket.audioFrames == 0)
		// Explicit user-initiated interrupt still stops playback and notifies the server.
		session.interrupt()
		#expect(!audio.isPlaying)
		#expect(socket.json.contains(VoiceClientMessage.interrupt.json))
		session.hangUp()
		await task.value
	}

	@Test func speakingOverTheAgentInterruptsWhenBargeInEnabled() async {
		let (session, task) = await inCall(allowBargeIn: true)
		socket.push(.data(Data([1, 2])))
		await eventually { audio.isPlaying }
		audio.speak(level: 0.2)
		audio.speak(level: 0.2)
		await eventually { socket.json.contains(VoiceClientMessage.interrupt.json) }
		#expect(!audio.isPlaying)
		#expect(socket.json.contains(VoiceClientMessage.startOfSpeech.json))
		#expect(socket.audioFrames == 2)
		session.hangUp()
		await task.value
	}

	@Test func mutedMicrophoneSendsNothing() async {
		let (session, task) = await inCall()
		session.toggleMute()
		audio.speak(level: 0.2)
		audio.speak(level: 0.2)
		try? await Task.sleep(for: .milliseconds(50))
		#expect(socket.audioFrames == 0)
		session.hangUp()
		await task.value
	}

	@Test func liveTranscript() async {
		let (session, task) = await inCall()
		socket.push(["type": "transcript_interim", "text": "hel"])
		await eventually { session.interim == "hel" }
		socket.push(["type": "transcript", "role": "user", "text": "hello"])
		socket.push(["type": "transcript_start", "role": "assistant"])
		socket.push(["type": "transcript_delta", "text": "Hi "])
		socket.push(["type": "transcript_delta", "text": "there"])
		await eventually { session.transcript.last?.text == "Hi there" }
		#expect(session.interim == nil)
		#expect(session.transcript.map(\.role) == [.user, .assistant])
		session.hangUp()
		await task.value
	}

	/// A transcript that arrives after its reply began goes above it, and the reply keeps streaming.
	@MainActor
	@Test func lateTranscriptGoesAboveTheReply() throws {
		let session = VoiceSession(connector: { FakeVoiceSocket() })
		for json in [
			#"{"type":"transcript_start","role":"assistant"}"#,
			#"{"type":"transcript","role":"user","text":"hello","late":true}"#,
			#"{"type":"transcript_delta","text":"Hi."}"#,
		] {
			session.handle(try #require(VoiceServerMessage(json)))
		}
		#expect(session.transcript.map(\.role) == [.user, .assistant])
		#expect(session.transcript.map(\.text) == ["hello", "Hi."])
	}

	@Test func droppedCallSaysSo() async {
		let (session, task) = await inCall()
		socket.close()
		await task.value
		#expect(session.phase == .idle)
		#expect(session.errorText == VoiceSession.dropped)
	}

	@Test func refusedMicrophoneNeverConnects() async {
		let session = VoiceSession(connector: { Issue.record("connected"); return FakeVoiceSocket() }, permission: { false })
		await session.call()
		#expect(session.errorText == VoiceSession.microphoneDenied)
		#expect(session.phase == .idle)
	}

	@Test func toggleMuteTogglesStateWithoutDroppingCall() async {
		let (session, task) = await inCall()
		#expect(!session.isMuted)
		session.toggleMute()
		#expect(session.isMuted)
		session.toggleMute()
		#expect(!session.isMuted)
		#expect(session.phase == .inCall)
		session.hangUp()
		await task.value
	}
}
