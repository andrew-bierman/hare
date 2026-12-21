import Foundation

/// A text WebSocket to an agent (`URLSessionWebSocketTask` in the app, a fake in tests).
public protocol ChatSocket: Sendable {
	func send(_ text: String) async throws
	/// The next text frame; throws once the socket closes.
	func receive() async throws -> String
	func close()
}

/// Opens a new socket to the agent with a fresh connect token. Called on every connect and reconnect,
/// since a connect token lives five minutes.
public typealias ChatConnector = @Sendable () async throws -> any ChatSocket

public struct URLSessionChatSocket: ChatSocket, @unchecked Sendable {
	private let task: URLSessionWebSocketTask

	public init(url: URL, session: URLSession = .shared) {
		task = session.webSocketTask(with: url)
		// Agent replies can be large (tool output, a long thread on connect).
		task.maximumMessageSize = 16 * 1024 * 1024
		task.resume()
	}

	public func send(_ text: String) async throws {
		try await task.send(.string(text))
	}

	public func receive() async throws -> String {
		switch try await task.receive() {
		case .string(let text): return text
		case .data(let data): return String(decoding: data, as: UTF8.self)
		@unknown default: return ""
		}
	}

	public func close() {
		task.cancel(with: .normalClosure, reason: nil)
	}

	/// The agent socket for a connect token: hare-web forwards `/agents/*` to hare-agents, so the app
	/// connects to the same origin it signs in to. Native clients send no `Origin`.
	public static func url(baseURL: URL, token: ConnectToken) -> URL {
		var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)!
		components.scheme = components.scheme == "http" ? "ws" : "wss"
		components.path = "/agents/\(token.agent)/\(token.name)"
		components.queryItems = [URLQueryItem(name: "hare_token", value: token.token)]
		return components.url!
	}
}
