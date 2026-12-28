import Foundation

/// A text WebSocket to an agent (`URLSessionWebSocketTask` in the app, a fake in tests).
public protocol ChatSocket: Sendable {
	func send(_ text: String) async throws
	/// The next text frame; throws once the socket closes.
	func receive() async throws -> String
	/// Whether the other end still answers, waiting at most `timeout`.
	func isAlive(timeout: Duration) async -> Bool
	func close()
}

extension ChatSocket {
	/// In-memory sockets have no connection to lose.
	public func isAlive(timeout: Duration) async -> Bool { true }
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

	/// A WebSocket ping. Without one, a half-open connection (sleep, a network change) leaves `receive` waiting.
	public func isAlive(timeout: Duration) async -> Bool {
		let (answers, continuation) = AsyncStream.makeStream(of: Bool.self)
		task.sendPing { error in
			continuation.yield(error == nil)
			continuation.finish()
		}
		let timer = Task {
			try? await Task.sleep(for: timeout)
			continuation.yield(false)
			continuation.finish()
		}
		defer { timer.cancel() }
		for await answer in answers { return answer }
		return false
	}

	public func close() {
		task.cancel(with: .normalClosure, reason: nil)
	}

	/// The agent socket for a connect token: hare-web forwards `/agents/*` to hare-agents, so the app
	/// connects to the same origin it signs in to. Native clients send no `Origin`.
	/// When `supportsElicitation` is true, advertises `hare_elicitation=1` so the agent tags this socket
	/// as capable of rendering MCP elicitation prompts.
	public static func url(baseURL: URL, token: ConnectToken, supportsElicitation: Bool = true) -> URL {
		var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)!
		components.scheme = components.scheme == "http" ? "ws" : "wss"
		components.path = "/agents/\(token.agent)/\(token.name)"
		var items = [URLQueryItem(name: "hare_token", value: token.token)]
		if supportsElicitation {
			items.append(URLQueryItem(name: ElicitationPrompt.clientQueryParam, value: "1"))
		}
		components.queryItems = items
		return components.url!
	}
}
