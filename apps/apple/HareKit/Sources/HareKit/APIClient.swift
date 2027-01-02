import Foundation

public enum APIError: LocalizedError, Equatable {
	/// A non-2xx response with hare's `{ error, message }` body (or the status alone).
	case server(status: Int, error: String, message: String)

	public var errorDescription: String? {
		switch self {
		case .server(_, _, let message): message
		}
	}
}

/// The account deletion was sent and nothing says how it went: the account may be gone.
public struct DeletionUnanswered: LocalizedError {
	public let underlying: any Error

	public init(_ underlying: any Error) {
		self.underlying = underlying
	}

	public var errorDescription: String? { underlying.localizedDescription }
}

/// Sends HTTP requests; `URLSession` in the app, a fake in tests.
public protocol HTTPTransport: Sendable {
	func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
	/// Sends without following redirects, so an OAuth redirect's `Location` is visible.
	func sendWithoutRedirects(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

public extension HTTPTransport {
	/// Fakes that return a 3xx response themselves can use this default.
	func sendWithoutRedirects(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
		try await send(request)
	}
}

extension URLSession: HTTPTransport {
	public func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
		let (data, response) = try await data(for: request)
		guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
		return (data, http)
	}

	public func sendWithoutRedirects(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
		let (data, response) = try await data(for: request, delegate: NoRedirectDelegate())
		guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
		return (data, http)
	}
}

private final class NoRedirectDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
	func urlSession(
		_ session: URLSession,
		task: URLSessionTask,
		willPerformHTTPRedirection response: HTTPURLResponse,
		newRequest request: URLRequest,
		completionHandler: @escaping (URLRequest?) -> Void
	) {
		completionHandler(nil)
	}
}

/// The real client: GitHub sign-in through hare-web's OAuth provider (authorization code + PKCE), tokens in a
/// `TokenStore` (the Keychain), and `/api/v1` with the access token as bearer. It refreshes a stale access
/// token before a call and once more after a 401; a refused refresh signs out.
public actor APIClient: HareClient {
	private static let pathSegmentAllowed = CharacterSet.urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))

	public let baseURL: URL
	let apiRootURL: URL
	private let flow: OAuthFlow
	let transport: any HTTPTransport
	private let store: any TokenStore
	let chatTransport: ChatTransport
	let encoder = JSONEncoder()
	let decoder = JSONDecoder()
	private var refreshing: Task<TokenSet, any Error>?
	private var unsavedTokens: TokenSet?
	private var signedOut = false
	private var inFlightMe: Task<Me, any Error>?
	private var onSessionInvalidated: (@Sendable () -> Void)?
	/// Connect tokens for reading threads over HTTP, by agent, reused until shortly before they expire.
	var threadTokens: [Agent.ID: (token: ConnectToken, fetchedAt: Date)] = [:]

	public init(
		baseURL: URL, store: any TokenStore = KeychainTokenStore(), transport: any HTTPTransport = URLSession.shared,
		chatTransport: ChatTransport = .platformDefault
	) {
		self.baseURL = baseURL
		self.apiRootURL = baseURL.appending(path: "/")
		flow = OAuthFlow(baseURL: baseURL)
		self.store = store
		self.transport = transport
		self.chatTransport = chatTransport
	}

	public func setSessionInvalidatedHandler(_ handler: (@Sendable () -> Void)?) async {
		onSessionInvalidated = handler
	}

	public func hasSession() async -> Bool {
		if signedOut { return false }
		return (try? loadCurrentTokens()) != nil
	}

	public func signIn(using authenticate: WebAuthenticate) async throws {
		let pkce = PKCE()
		let state = PKCE.randomURLSafe(byteCount: 16)
		let callback = try await authenticate(flow.authorizeURL(pkce: pkce, state: state), OAuthClient.callbackScheme)
		let code = try flow.code(from: callback, expectedState: state)
		let tokens = try await tokenRequest(flow.codeExchangeRequest(code: code, pkce: pkce))
		signedOut = false
		persist(tokens)
	}

	/// Native Sign in with Apple: hare-web verifies the identity token and starts a browser session,
	/// which authorizes the `hare-apple` PKCE client, then its code is exchanged for Keychain tokens.
	public func signInWithApple(_ credential: AppleSignInCredential) async throws {
		guard !credential.identityToken.isEmpty else {
			throw SignInError.denied("Apple returned no identity token")
		}
		let (data, response) = try await transport.send(flow.appleSignInRequest(credential))
		guard (200..<300).contains(response.statusCode) else {
			struct AppleErrorBody: Decodable {
				let message: String?
				let error: String?
				let code: String?
			}
			let body = try? decoder.decode(AppleErrorBody.self, from: data)
			let reason = body?.message ?? body?.error ?? body?.code ?? "HTTP \(response.statusCode)"
			if response.statusCode >= 500 { throw apiError(data, response) }
			throw SignInError.denied(reason)
		}
		guard let cookie = OAuthFlow.cookieHeader(from: response) else {
			throw SignInError.tokenRequestFailed("hare-web did not set a session cookie")
		}

		let pkce = PKCE()
		let state = PKCE.randomURLSafe(byteCount: 16)
		var authorize = URLRequest(url: flow.authorizeURL(pkce: pkce, state: state))
		authorize.httpMethod = "GET"
		authorize.httpShouldHandleCookies = false
		authorize.cachePolicy = .reloadIgnoringLocalCacheData
		authorize.setValue(cookie, forHTTPHeaderField: "Cookie")
		// No `Accept: application/json`: hare-web then answers with the 302 Location for `hare://oauth/callback`.
		let (authorizeData, authorizeResponse) = try await transport.sendWithoutRedirects(authorize)
		guard let location = authorizeResponse.value(forHTTPHeaderField: "Location"),
			let callback = URL(string: location, relativeTo: baseURL)?.absoluteURL,
			callback.scheme == OAuthClient.callbackScheme
		else {
			if authorizeResponse.statusCode >= 500 { throw apiError(authorizeData, authorizeResponse) }
			let locationPath = authorizeResponse.value(forHTTPHeaderField: "Location")
				.flatMap { URL(string: $0, relativeTo: baseURL)?.path }
			let detail = locationPath.map { "HTTP \(authorizeResponse.statusCode) -> \($0)" }
				?? "HTTP \(authorizeResponse.statusCode)"
			throw SignInError.tokenRequestFailed(
				"hare-web did not complete the native redirect (\(detail))")
		}
		let code = try flow.code(from: callback, expectedState: state)
		let tokens = try await tokenRequest(flow.codeExchangeRequest(code: code, pkce: pkce))
		signedOut = false
		persist(tokens)
	}

	public func signOut() async {
		refreshing?.cancel()
		refreshing = nil
		inFlightMe?.cancel()
		inFlightMe = nil
		threadTokens = [:]
		signedOut = true
		unsavedTokens = nil
		try? store.clear()
	}

	/// Failures to connect at all: the request did not leave the device.
	private static let neverSent: Set<URLError.Code> = [
		.notConnectedToInternet, .cannotConnectToHost, .cannotFindHost, .dnsLookupFailed, .dataNotAllowed,
		.internationalRoamingOff, .secureConnectionFailed,
	]

	public func deleteAccount() async throws -> Bool {
		// A renewal that fails here has sent nothing, so it is not mistaken for a lost reply.
		_ = try await validTokens()
		let data: Data
		let response: HTTPURLResponse
		do {
			(data, response) = try await send("me", method: "DELETE")
		} catch let error as URLError
			where !Self.neverSent.contains(error.code)
		{
			throw DeletionUnanswered(error)
		}
		guard (200..<300).contains(response.statusCode) else {
			let refusal = apiError(data, response)
			if response.statusCode >= 500 { throw DeletionUnanswered(refusal) }
			throw refusal
		}
		refreshing?.cancel()
		refreshing = nil
		inFlightMe?.cancel()
		inFlightMe = nil
		threadTokens = [:]
		signedOut = true
		unsavedTokens = nil
		try? store.clear()
		let body = try? decoder.decode(JSONValue.self, from: data)
		return body?["appleAccessRemains"]?.bool == true
	}

	public func orgs() async throws -> [Org] {
		try await me().orgs
	}

	public func currentUser() async throws -> Me.User? {
		try await me().user
	}

	/// Fetches `/api/v1/me`, coalescing concurrent callers (e.g. `loadOrgs` and `loadUser` on launch/refresh)
	/// into a single authenticated HTTP request.
	public func me() async throws -> Me {
		if let inFlightMe {
			return try await inFlightMe.value
		}
		let task = Task { try await self.get(Me.self, "me") }
		inFlightMe = task
		defer {
			if inFlightMe == task { inFlightMe = nil }
		}
		return try await task.value
	}



	// MARK: - Internals

	func escape(_ segment: String) -> String {
		segment.addingPercentEncoding(withAllowedCharacters: Self.pathSegmentAllowed) ?? segment
	}

	func get<T: Decodable>(_ type: T.Type, _ path: String) async throws -> T {
		try await call(type, path, method: "GET")
	}

	func call<T: Decodable>(_ type: T.Type, _ path: String, method: String, body: Data? = nil, timeout: TimeInterval = 60) async throws -> T {
		let (data, response) = try await send(path, method: method, body: body, timeout: timeout)
		guard (200..<300).contains(response.statusCode) else { throw apiError(data, response) }
		return try decoder.decode(T.self, from: data)
	}

	/// Sends an API request, refreshing a stale token before it and retrying once after a 401.
	func send(_ path: String, method: String, body: Data? = nil, timeout: TimeInterval = 60) async throws -> (Data, HTTPURLResponse) {
		try await sendAuthorized { token in
			apiRequest(path, method: method, token: token, body: body, timeout: timeout)
		}
	}

	func sendAuthorized(_ buildRequest: (String) -> URLRequest) async throws -> (Data, HTTPURLResponse) {
		var tokens = try await validTokens()
		var (data, response) = try await transport.send(buildRequest(tokens.accessToken))
		if response.statusCode == 401 {
			tokens = try await refresh(from: tokens)
			(data, response) = try await transport.send(buildRequest(tokens.accessToken))
		}
		return (data, response)
	}

	func apiRequest(_ path: String, method: String, token: String, body: Data? = nil, timeout: TimeInterval = 60) -> URLRequest {
		var request = URLRequest(url: URL(string: "api/v1/\(path)", relativeTo: apiRootURL)!.absoluteURL)
		request.httpMethod = method
		request.timeoutInterval = timeout
		request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
		request.setValue("application/json", forHTTPHeaderField: "Accept")
		if let body {
			request.httpBody = body
			request.setValue("application/json", forHTTPHeaderField: "Content-Type")
		}
		return request
	}

	private func validTokens() async throws -> TokenSet {
		if signedOut { throw SignInError.notSignedIn }
		guard let tokens = try loadCurrentTokens() else {
			invalidateSession()
			throw SignInError.notSignedIn
		}
		return tokens.isStale() ? try await refresh(from: tokens) : tokens
	}

	/// The newest tokens: an unsaved rotation first (retrying its save), then the store.
	private func loadCurrentTokens() throws -> TokenSet? {
		if let unsaved = unsavedTokens {
			do {
				try store.save(unsaved)
				unsavedTokens = nil
			} catch {
				// Keep the in-memory copy; the next use retries the save.
			}
			return unsaved
		}
		return try store.load()
	}

	private func persist(_ tokens: TokenSet) {
		do {
			try store.save(tokens)
			unsavedTokens = nil
		} catch {
			unsavedTokens = tokens
		}
	}

	private func invalidateSession() {
		signedOut = true
		unsavedTokens = nil
		try? store.clear()
		onSessionInvalidated?()
	}

	/// One refresh at a time; concurrent callers share it.
	private func refresh(from tokens: TokenSet) async throws -> TokenSet {
		if let refreshing { return try await refreshing.value }
		guard let stored = try loadCurrentTokens() else {
			invalidateSession()
			throw SignInError.notSignedIn
		}
		// Another call renewed while this one was in flight. Its refresh token is the live one: the server
		// rotates on every use, and a replayed old one ends the sign-in on every device.
		if stored.accessToken != tokens.accessToken && !stored.isStale() { return stored }
		let task = Task { try await self.renew(stored, mayRetry: true) }
		refreshing = task
		defer {
			if refreshing == task { refreshing = nil }
		}
		return try await task.value
	}

	/// Trades the stored refresh token for a new set and keeps it. A refusal ends the sign-in, unless another
	/// process sharing the Keychain item has rotated the token meanwhile: then its tokens are used.
	private func renew(_ stored: TokenSet, mayRetry: Bool) async throws -> TokenSet {
		guard let refreshToken = stored.refreshToken else {
			invalidateSession()
			throw SignInError.notSignedIn
		}
		do {
			let renewed = try await tokenRequest(flow.refreshRequest(refreshToken: refreshToken))
			// A sign-out while the request was in flight cancels it: do not bring the session back.
			try Task.checkCancellation()
			persist(renewed)
			return renewed
		} catch is SignInError {
			guard mayRetry, let current = try? loadCurrentTokens(), let rotated = current.refreshToken,
				rotated != refreshToken
			else {
				invalidateSession()
				throw SignInError.notSignedIn
			}
			return current.isStale() ? try await renew(current, mayRetry: false) : current
		}
	}

	private func tokenRequest(_ request: URLRequest) async throws -> TokenSet {
		let (data, response) = try await transport.send(request)
		guard response.statusCode == 200 else {
			// Server errors, timeouts, and rate limits are not refusals: keep the sign-in and let the caller retry.
			if response.statusCode >= 500 || response.statusCode == 408 || response.statusCode == 429 {
				throw apiError(data, response)
			}
			struct OAuthErrorBody: Decodable { let error: String }
			let reason = (try? decoder.decode(OAuthErrorBody.self, from: data))?.error ?? "HTTP \(response.statusCode)"
			throw SignInError.tokenRequestFailed(reason)
		}
		return try OAuthFlow.tokens(from: data)
	}

	func apiError(_ data: Data, _ response: HTTPURLResponse) -> APIError {
		let body = try? decoder.decode(APIErrorBody.self, from: data)
		return .server(
			status: response.statusCode,
			error: body?.error ?? "HTTP_\(response.statusCode)",
			message: body?.message ?? HTTPURLResponse.localizedString(forStatusCode: response.statusCode)
		)
	}
}
