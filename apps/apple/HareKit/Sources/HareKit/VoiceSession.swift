import Foundation
import Observation

/// The system's side of a call (`CallKitCall` on iOS): it shows the session as a phone call on the lock screen, in
/// the car and on headsets, and takes mute and hang up from there. One instance per call.
@MainActor
public protocol SystemCall: AnyObject {
	/// Places the call. True once the system has taken it and activated the audio session; false if it won't
	/// take it, and the app then runs the audio session itself.
	func begin(_ voice: VoiceSession) async -> Bool
	/// The agent answered.
	func connected()
	func setMuted(_ muted: Bool)
	/// The call is over; `byRemote` when it wasn't hung up here. Safe to repeat.
	func end(byRemote: Bool)
}

/// One voice call with an agent over `agents/voice` protocol v1, on its own socket to the same DO as chat.
/// Spoken turns run in the same thread as typed ones, so the chat shows them too; this drives the call:
/// microphone up, speech down, barge-in, and the live transcript. Ported from the web `VoiceClient`.
@MainActor
@Observable
public final class VoiceSession: Identifiable {
	public enum Phase: Equatable, Sendable {
		case idle, requestingMicrophone, connecting, inCall
	}

	public struct Line: Identifiable, Equatable, Sendable {
		public let id: Int
		public let role: VoiceRole
		public var text: String
	}

	public private(set) var phase: Phase = .idle
	/// What the agent is doing: listening, thinking or speaking.
	public private(set) var status: VoiceStatus = .idle
	/// This call's turns, as the agent heard and spoke them.
	public private(set) var transcript: [Line] = []
	/// What the transcriber has heard of the turn in progress.
	public private(set) var interim: String?
	public private(set) var isMuted = false
	/// Why the last call couldn't start or ended on its own.
	public private(set) var errorText: String?

	public static let microphoneDenied =
		"Microphone access is off. Allow the microphone for Hare in Settings, then call again."
	public static let dropped = "Call dropped. Everything said so far is in the thread."

	public let allowBargeIn: Bool
	private let connector: VoiceConnector
	private let makeAudio: (@Sendable () -> any VoiceAudio)?
	private let systemCall: (any SystemCall)?
	private let permission: MicrophonePermission
	private let clock: @Sendable () -> TimeInterval
	private var socket: (any VoiceSocket)?
	private var audio: (any VoiceAudio)?
	private var detector: SpeechDetector
	private var format = VoiceAudioFormat.mp3
	private var sampleRate = 16_000
	/// The agent answered `start_call` (`audio_config` or a non-idle status).
	private var acknowledged = false
	private var hungUp = false
	private var nextLine = 0

	/// Whether the agent is currently speaking (either by status or active audio playback).
	public var isAgentSpeaking: Bool {
		status == .speaking || audio?.isPlaying == true
	}

	public init(
		connector: @escaping VoiceConnector, makeAudio: (@Sendable () -> any VoiceAudio)? = nil,
		permission: @escaping MicrophonePermission = VoicePermission.request,
		clock: @escaping @Sendable () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
		allowBargeIn: Bool = false, systemCall: (any SystemCall)? = nil
	) {
		self.connector = connector
		self.makeAudio = makeAudio
		self.systemCall = systemCall
		self.permission = permission
		self.clock = clock
		self.allowBargeIn = allowBargeIn
		self.detector = SpeechDetector(allowBargeIn: allowBargeIn)
	}

	/// Places a call and returns when it ends: hung up, dropped, or refused.
	public func call() async {
		guard phase == .idle else { return }
		reset()
		phase = .requestingMicrophone
		guard await permission() else {
			errorText = Self.microphoneDenied
			phase = .idle
			return
		}
		guard !hungUp else { return finish() }
		phase = .connecting
		let inSystemCall = await systemCall?.begin(self) ?? false
		guard !hungUp else { return finish() }
		do {
			let socket = try await connector()
			self.socket = socket
			guard !hungUp else {
				socket.close()
				return finish()
			}
			send(.hello)
			// The agent picks the format (`audio_config`); pcm16 skips decoding when it can.
			send(.startCall(preferredFormat: .pcm16))
			let audio = makeAudio?() ?? EngineVoiceAudio(activatesSession: !inSystemCall)
			self.audio = audio
			let chunks = try audio.start()
			await withTaskGroup(of: Void.self) { group in
				group.addTask { await self.receive(from: socket) }
				group.addTask { await self.capture(chunks) }
				await group.next()
				socket.close()
				audio.stop()
				group.cancelAll()
			}
		} catch {
			errorText = error.localizedDescription
		}
		finish()
	}

	/// Returns once a call just placed is up or over, or after `timeout`.
	public func waitUntilStarted(timeout: Duration = .seconds(15)) async {
		let clock = ContinuousClock()
		let deadline = clock.now + timeout
		// The first pause lets the task running `call()` leave `.idle`.
		repeat {
			guard (try? await clock.sleep(for: .milliseconds(200))) != nil else { return }
		} while (phase == .requestingMicrophone || phase == .connecting) && clock.now < deadline
	}

	/// Ends the call.
	public func hangUp() {
		hungUp = true
		send(.endCall)
		socket?.close()
		audio?.stop()
		systemCall?.end(byRemote: false)
		if phase == .requestingMicrophone { phase = .idle }
	}

	public func toggleMute() {
		setMuted(!isMuted)
	}

	public func setMuted(_ muted: Bool) {
		guard muted != isMuted else { return }
		isMuted = muted
		if muted, detector.reset() { send(.endOfSpeech) }
		systemCall?.setMuted(muted)
	}

	/// The system gave the audio session back, say after Siri.
	public func audioSessionActivated() {
		audio?.resume()
	}

	/// Explicitly interrupts the agent's current spoken reply (user-initiated).
	public func interrupt() {
		guard phase == .inCall else { return }
		_ = detector.reset()
		audio?.stopPlayback()
		send(.interrupt)
	}

	// MARK: - Frames

	private func receive(from socket: any VoiceSocket) async {
		while true {
			guard let frame = try? await socket.receive() else { return }
			switch frame {
			case .text(let text):
				if let message = VoiceServerMessage(text) { handle(message) }
			case .data(let data):
				if acknowledged { audio?.play(data, format: format, sampleRate: sampleRate) }
			}
			if phase == .idle { return }
		}
	}

	/// Applies one message from the agent.
	public func handle(_ message: VoiceServerMessage) {
		switch message {
		case .welcome(let version):
			if version != VoiceClientMessage.protocolVersion {
				print("Voice protocol mismatch: app \(VoiceClientMessage.protocolVersion), agent \(version)")
			}
		case .audioConfig(let format, let sampleRate):
			self.format = format
			self.sampleRate = sampleRate
			acknowledge()
		case .status(let status):
			self.status = status
			if status != .idle {
				acknowledge()
				if status == .listening { errorText = nil }
			} else if acknowledged {
				// The agent ended the call.
				phase = .idle
			}
		case .transcriptInterim(let text):
			interim = text.isEmpty ? nil : text
		case .transcript(let role, let text):
			interim = nil
			if role == .user, allowBargeIn, audio?.isPlaying == true { audio?.stopPlayback() }
			append(role, text)
		case .lateTranscript(let text):
			interim = nil
			append(.user, text)
			// It was said before the reply that is showing, and the reply's deltas go to the last line.
			let count = transcript.count
			if count > 1, transcript[count - 2].role == .assistant { transcript.swapAt(count - 2, count - 1) }
		case .transcriptStart(let role):
			append(role, "")
		case .transcriptDelta(let text):
			if let last = transcript.indices.last, transcript[last].role == .assistant { transcript[last].text += text }
		case .transcriptEnd(let text):
			if let last = transcript.indices.last, transcript[last].role == .assistant { transcript[last].text = text }
		case .playbackInterrupt:
			audio?.stopPlayback()
		case .error(let message, _):
			errorText = message
			// A call that never started is over; during a call the agent says so with `status: idle`.
			if !acknowledged { phase = .idle }
		case .completionOutcome, .other:
			break
		}
	}

	private func acknowledge() {
		acknowledged = true
		guard phase == .connecting else { return }
		phase = .inCall
		systemCall?.connected()
	}

	private func append(_ role: VoiceRole, _ text: String) {
		nextLine += 1
		transcript.append(Line(id: nextLine, role: role, text: text))
	}

	// MARK: - Microphone

	private func capture(_ chunks: AsyncStream<VoiceChunk>) async {
		for await chunk in chunks {
			if phase == .idle { return }
			guard !isMuted else { continue }
			// Half-duplex gating when barge-in is disabled: suppress mic frames while the agent is speaking
			// so speaker bleed and ambient noise cannot trigger client or server-side interruption.
			if !allowBargeIn, isAgentSpeaking {
				if detector.reset() { send(.endOfSpeech) }
				continue
			}
			socket?.send(.data(chunk.pcm))
			for event in detector.process(level: chunk.level, playing: audio?.isPlaying == true, now: clock()) {
				switch event {
				case .startOfSpeech: send(.startOfSpeech)
				case .endOfSpeech: send(.endOfSpeech)
				case .interrupt:
					audio?.stopPlayback()
					send(.interrupt)
				}
			}
		}
	}

	private func send(_ message: VoiceClientMessage) {
		socket?.send(.text(message.encodedJSON))
	}

	private func reset() {
		transcript = []
		interim = nil
		errorText = nil
		isMuted = false
		status = .idle
		acknowledged = false
		hungUp = false
		_ = detector.reset()
	}

	private func finish() {
		if !hungUp, errorText == nil { errorText = Self.dropped }
		systemCall?.end(byRemote: !hungUp)
		socket = nil
		audio = nil
		interim = nil
		status = .idle
		phase = .idle
	}
}
