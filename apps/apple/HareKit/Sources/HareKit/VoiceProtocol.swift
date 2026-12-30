#if canImport(CoreFoundation)
import CoreFoundation
#endif
import Foundation

// `agents/voice` protocol v1, pinned to agents 0.37.1 (`VoiceClientMessage` and `VoiceServerMessage` in
// `agents/dist/voice/types`), as the web `VoiceClient` speaks it to `withVoice(Think)`: JSON control frames
// both ways, PCM16 mono 16 kHz binary frames up, and binary speech down in the format `audio_config` names.

public enum VoiceStatus: String, Sendable, Equatable {
	case idle, listening, thinking, speaking
}

public enum VoiceAudioFormat: String, Sendable, Equatable {
	case mp3, pcm16, wav, opus
}

public enum VoiceRole: String, Sendable, Equatable {
	case user, assistant
}

/// What the app sends.
public enum VoiceClientMessage: Equatable, Sendable {
	public static let protocolVersion = 1

	case hello
	case startCall(preferredFormat: VoiceAudioFormat?)
	case endCall
	case startOfSpeech
	case endOfSpeech
	case interrupt
	case textMessage(String)

	public var json: JSONValue {
		switch self {
		case .hello: ["type": "hello", "protocol_version": .number(Double(Self.protocolVersion))]
		case .startCall(let format?): ["type": "start_call", "preferred_format": .string(format.rawValue)]
		case .startCall(nil): ["type": "start_call"]
		case .endCall: ["type": "end_call"]
		case .startOfSpeech: ["type": "start_of_speech"]
		case .endOfSpeech: ["type": "end_of_speech"]
		case .interrupt: ["type": "interrupt"]
		case .textMessage(let text): ["type": "text_message", "text": .string(text)]
		}
	}

	/// Pre-serialized compact JSON for static control frames (matching `json.jsonString` exactly).
	public var encodedJSON: String {
		switch self {
		case .hello: #"{"protocol_version":1,"type":"hello"}"#
		case .startCall(.mp3): #"{"preferred_format":"mp3","type":"start_call"}"#
		case .startCall(.pcm16): #"{"preferred_format":"pcm16","type":"start_call"}"#
		case .startCall(.wav): #"{"preferred_format":"wav","type":"start_call"}"#
		case .startCall(.opus): #"{"preferred_format":"opus","type":"start_call"}"#
		case .startCall(nil): #"{"type":"start_call"}"#
		case .endCall: #"{"type":"end_call"}"#
		case .startOfSpeech: #"{"type":"start_of_speech"}"#
		case .endOfSpeech: #"{"type":"end_of_speech"}"#
		case .interrupt: #"{"type":"interrupt"}"#
		case .textMessage: json.jsonString
		}
	}
}

/// What the agent sends on the voice socket. The socket is a full agent connection, so chat frames
/// (`cf_agent_*`) arrive too; those, `diagnostic`, `metrics` and anything newer are `.other`.
public enum VoiceServerMessage: Equatable, Sendable {
	case welcome(protocolVersion: Int)
	case status(VoiceStatus)
	case audioConfig(format: VoiceAudioFormat, sampleRate: Int)
	case transcript(role: VoiceRole, text: String)
	/// The transcript of what the caller said, arriving after the reply to it began.
	case lateTranscript(String)
	case transcriptStart(role: VoiceRole)
	case transcriptDelta(String)
	case transcriptEnd(String)
	case transcriptInterim(String)
	case playbackInterrupt
	case completionOutcome(code: String, partialOutput: Bool)
	case error(message: String, retryable: Bool)
	case other(type: String)

	/// The types defined by protocol v1 that the app reads; `metrics`, `turn_metrics` and `diagnostic` are
	/// part of v1 too, and only informational.
	public static let voiceTypes: Set<String> = [
		"welcome", "status", "audio_config", "transcript", "transcript_start", "transcript_delta", "transcript_end",
		"transcript_interim", "playback_interrupt", "completion_outcome", "error", "metrics", "turn_metrics", "diagnostic",
	]

	public init?(_ text: String) {
		guard !text.isEmpty else { return nil }
		let raw: Any?
		if let parsed = text.utf8.withContiguousStorageIfAvailable({ buffer -> Any? in
			guard let base = buffer.baseAddress else { return nil }
			let slice = Data(
				bytesNoCopy: UnsafeMutableRawPointer(mutating: base),
				count: buffer.count,
				deallocator: .none
			)
			return try? JSONSerialization.jsonObject(with: slice, options: [])
		}) {
			raw = parsed
		} else {
			raw = try? JSONSerialization.jsonObject(with: Data(text.utf8), options: [])
		}
		guard let dict = raw as? [String: Any], let type = dict["type"] as? String else { return nil }
		self.init(type: type, dictionary: dict)
	}

	private init(type: String, dictionary dict: [String: Any]) {
		switch type {
		case "welcome":
			self = .welcome(protocolVersion: Self.jsonInt(dict["protocol_version"]) ?? 0)
		case "status":
			self = (dict["status"] as? String).flatMap(VoiceStatus.init).map(Self.status) ?? .other(type: type)
		case "audio_config":
			let rate = Self.jsonInt(dict["sampleRate"]) ?? 16_000
			self = .audioConfig(
				format: (dict["format"] as? String).flatMap(VoiceAudioFormat.init) ?? .mp3,
				sampleRate: rate > 0 ? rate : 16_000
			)
		case "transcript":
			let text = dict["text"] as? String ?? ""
			if Self.jsonBool(dict["late"]) == true {
				self = .lateTranscript(text)
			} else {
				let role = (dict["role"] as? String).flatMap(VoiceRole.init) ?? .assistant
				self = .transcript(role: role, text: text)
			}
		case "transcript_start":
			let role = (dict["role"] as? String).flatMap(VoiceRole.init) ?? .assistant
			self = .transcriptStart(role: role)
		case "transcript_delta":
			self = .transcriptDelta(dict["text"] as? String ?? "")
		case "transcript_end":
			self = .transcriptEnd(dict["text"] as? String ?? "")
		case "transcript_interim":
			self = .transcriptInterim(dict["text"] as? String ?? "")
		case "playback_interrupt":
			self = .playbackInterrupt
		case "completion_outcome":
			self = .completionOutcome(
				code: dict["code"] as? String ?? "",
				partialOutput: Self.jsonBool(dict["partialOutput"]) ?? false
			)
		case "error":
			self = .error(
				message: dict["message"] as? String ?? "The call failed.",
				retryable: Self.jsonBool(dict["retryable"]) ?? false
			)
		default:
			self = .other(type: type)
		}
	}

	init(type: String, frame: JSONValue) {
		switch type {
		case "welcome":
			self = .welcome(protocolVersion: Self.safeInt(frame["protocol_version"]?.number) ?? 0)
		case "status":
			self = frame["status"]?.string.flatMap(VoiceStatus.init).map(Self.status) ?? .other(type: type)
		case "audio_config":
			let rate = Self.safeInt(frame["sampleRate"]?.number) ?? 16_000
			self = .audioConfig(format: frame["format"]?.string.flatMap(VoiceAudioFormat.init) ?? .mp3, sampleRate: rate > 0 ? rate : 16_000)
		case "transcript":
			let text = frame["text"]?.string ?? ""
			if frame["late"]?.bool == true {
				self = .lateTranscript(text)
			} else {
				let role = frame["role"]?.string.flatMap(VoiceRole.init) ?? .assistant
				self = .transcript(role: role, text: text)
			}
		case "transcript_start":
			let role = frame["role"]?.string.flatMap(VoiceRole.init) ?? .assistant
			self = .transcriptStart(role: role)
		case "transcript_delta":
			self = .transcriptDelta(frame["text"]?.string ?? "")
		case "transcript_end":
			self = .transcriptEnd(frame["text"]?.string ?? "")
		case "transcript_interim":
			self = .transcriptInterim(frame["text"]?.string ?? "")
		case "playback_interrupt":
			self = .playbackInterrupt
		case "completion_outcome":
			self = .completionOutcome(code: frame["code"]?.string ?? "", partialOutput: frame["partialOutput"]?.bool ?? false)
		case "error":
			self = .error(message: frame["message"]?.string ?? "The call failed.", retryable: frame["retryable"]?.bool ?? false)
		default:
			self = .other(type: type)
		}
	}

	private static func isNSBoolean(_ number: NSNumber) -> Bool {
		#if canImport(CoreFoundation)
			return CFGetTypeID(number) == CFBooleanGetTypeID()
		#else
			return type(of: number) == type(of: NSNumber(value: true))
		#endif
	}

	private static func jsonBool(_ value: Any?) -> Bool? {
		guard let number = value as? NSNumber, isNSBoolean(number) else { return nil }
		return number.boolValue
	}

	private static func jsonInt(_ value: Any?) -> Int? {
		guard let number = value as? NSNumber, !isNSBoolean(number) else { return nil }
		return safeInt(number.doubleValue)
	}

	private static func safeInt(_ value: Double?) -> Int? {
		guard let value, value.isFinite, value >= Double(Int.min), value < Double(Int.max) else { return nil }
		return Int(value)
	}
}

/// A frame on the voice socket: JSON text or binary audio.
public enum VoiceFrame: Sendable, Equatable {
	case text(String)
	case data(Data)
}

/// The voice WebSocket: a second connection to the same agent DO as chat (`URLSessionWebSocketTask` in the
/// app, a fake in tests).
public protocol VoiceSocket: Sendable {
	/// Queues a frame; frames go out in the order queued. A failed send surfaces as `receive` throwing.
	func send(_ frame: VoiceFrame)
	/// The next frame; throws once the socket closes.
	func receive() async throws -> VoiceFrame
	func close()
}

/// Opens a voice socket with a fresh connect token.
public typealias VoiceConnector = @Sendable () async throws -> any VoiceSocket

public struct URLSessionVoiceSocket: VoiceSocket, @unchecked Sendable {
	private let task: URLSessionWebSocketTask

	public init(url: URL, session: URLSession = .shared) {
		task = session.webSocketTask(with: url)
		// The agent sends the thread on connect, as on the chat socket.
		task.maximumMessageSize = 16 * 1024 * 1024
		task.resume()
	}

	public func send(_ frame: VoiceFrame) {
		let message: URLSessionWebSocketTask.Message = switch frame {
		case .text(let text): .string(text)
		case .data(let data): .data(data)
		}
		task.send(message) { _ in }
	}

	public func receive() async throws -> VoiceFrame {
		switch try await task.receive() {
		case .string(let text): return .text(text)
		case .data(let data): return .data(data)
		@unknown default: return .text("")
		}
	}

	public func close() {
		task.cancel(with: .normalClosure, reason: nil)
	}
}
