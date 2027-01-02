import Foundation
import Testing

@testable import HareKit

/// Answers requests from a script and records them.
private actor FakeTransport: HTTPTransport {
	typealias Handler = @Sendable (URLRequest) -> (Int, String)
	typealias HeaderHandler = @Sendable (URLRequest) -> (Int, String, [String: String])
	private var handler: HeaderHandler
	private(set) var requests: [URLRequest] = []

	init(_ handler: @escaping Handler) {
		self.handler = { request in
			let (status, body) = handler(request)
			return (status, body, [:])
		}
	}

	init(headers handler: @escaping HeaderHandler) {
		self.handler = handler
	}

	nonisolated func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
		let (status, body, headers) = await record(request)
		let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: headers)!
		return (Data(body.utf8), response)
	}

	private func record(_ request: URLRequest) -> (Int, String, [String: String]) {
		requests.append(request)
		return handler(request)
	}
}

private let base = URL(string: "https://hare.test")!

private func form(_ request: URLRequest) -> [String: String] {
	let body = String(decoding: request.httpBody ?? Data(), as: UTF8.self)
	return Dictionary(uniqueKeysWithValues: body.split(separator: "&").map { pair in
		let parts = pair.split(separator: "=", maxSplits: 1).map { String($0).removingPercentEncoding ?? "" }
		return (parts[0], parts.count > 1 ? parts[1] : "")
	})
}

private let meBody = #"{"user":{"id":"u1","name":"Ada","email":"ada@example.com","image":null},"orgs":[{"id":"o1","name":"Personal","slug":"personal-u1","role":"owner"}]}"#

struct OAuthTests {
	@Test func pkceMatchesTheRFC7636Example() {
		let pkce = PKCE(verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
		#expect(pkce.challenge == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
	}

	@Test func generatedVerifiersAreLongAndUnique() {
		let a = PKCE(), b = PKCE()
		#expect(a.verifier.count >= 43 && a.verifier != b.verifier)
	}

	@Test func authorizeURLCarriesTheClientAndChallenge() throws {
		let pkce = PKCE()
		let url = OAuthFlow(baseURL: base).authorizeURL(pkce: pkce, state: "s1")
		let items = Dictionary(uniqueKeysWithValues: URLComponents(url: url, resolvingAgainstBaseURL: false)!
			.queryItems!.map { ($0.name, $0.value ?? "") })
		#expect(url.path == "/api/auth/oauth2/authorize")
		#expect(items["client_id"] == "hare-apple")
		#expect(items["redirect_uri"] == "hare://oauth/callback")
		#expect(items["code_challenge"] == pkce.challenge)
		#expect(items["code_challenge_method"] == "S256")
		#expect(items["scope"]?.contains("offline_access") == true)
	}

	@Test func callbackChecksStateAndErrors() throws {
		let flow = OAuthFlow(baseURL: base)
		#expect(try flow.code(from: URL(string: "hare://oauth/callback?code=c1&state=s1")!, expectedState: "s1") == "c1")
		#expect(throws: SignInError.stateMismatch) {
			try flow.code(from: URL(string: "hare://oauth/callback?code=c1&state=evil")!, expectedState: "s1")
		}
		#expect(throws: SignInError.denied("access_denied")) {
			try flow.code(from: URL(string: "hare://oauth/callback?error=access_denied&state=s1")!, expectedState: "s1")
		}
	}

	@Test func formEncodingEscapesReservedCharacters() {
		#expect(OAuthFlow.formEncode(["a": "x+y&z=/"]) == "a=x%2By%26z%3D%2F")
	}

	@Test func appleNonceUsesSHA256ForTheRequestAndKeepsTheRawValueForHareWeb() {
		let nonce = AppleSignIn.makeNonce(byteCount: 16)
		#expect(nonce.count == 32)
		#expect(AppleSignIn.makeNonce() != nonce)
		#expect(AppleSignIn.hashedNonce("abc") == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
	}

	@Test func cookieHeaderKeepsOnlyTheSetCookiePairs() {
		let response = HTTPURLResponse(
			url: base, statusCode: 200, httpVersion: nil,
			headerFields: ["Set-Cookie": "better-auth.session_token=abc.def; Path=/; HttpOnly; SameSite=Lax"])!
		#expect(OAuthFlow.cookieHeader(from: response) == "better-auth.session_token=abc.def")
	}
}

struct APIClientTests {
	@Test func signInExchangesTheCodeWithTheVerifierAndStoresTokens() async throws {
		let store = InMemoryTokenStore()
		let transport = FakeTransport { request in
			request.url?.path == "/api/auth/oauth2/token"
				? (200, #"{"access_token":"at1","refresh_token":"rt1","expires_in":3600,"token_type":"Bearer"}"#)
				: (200, meBody)
		}
		let client = APIClient(baseURL: base, store: store, transport: transport)
		let captured = Captured()
		try await client.signIn { url, scheme in
			#expect(scheme == "hare")
			await captured.set(url)
			let state = URLComponents(url: url, resolvingAgainstBaseURL: false)!.queryItems!.first { $0.name == "state" }!.value!
			return URL(string: "hare://oauth/callback?code=code1&state=\(state)")!
		}
		let authorize = try #require(await captured.url)
		let challenge = URLComponents(url: authorize, resolvingAgainstBaseURL: false)!.queryItems!.first { $0.name == "code_challenge" }!.value!

		let token = try #require(await transport.requests.first)
		let fields = form(token)
		#expect(fields["grant_type"] == "authorization_code")
		#expect(fields["code"] == "code1")
		#expect(fields["client_id"] == "hare-apple")
		#expect(fields["resource"] == "https://hare.test/api/v1")
		#expect(PKCE(verifier: fields["code_verifier"] ?? "").challenge == challenge)
		#expect(try store.load()?.accessToken == "at1")
		#expect(await client.hasSession())

		let orgs = try await client.orgs()
		#expect(orgs.map(\.id) == ["o1"])
		#expect(await transport.requests.last?.value(forHTTPHeaderField: "Authorization") == "Bearer at1")
	}

	@Test func aStaleAccessTokenIsRefreshedFirst() async throws {
		let store = InMemoryTokenStore(TokenSet(accessToken: "old", refreshToken: "rt1", expiresAt: .now))
		let transport = FakeTransport { request in
			request.url?.path == "/api/auth/oauth2/token"
				? (200, #"{"access_token":"new","refresh_token":"rt2","expires_in":3600}"#)
				: (200, meBody)
		}
		let client = APIClient(baseURL: base, store: store, transport: transport)
		_ = try await client.orgs()
		let requests = await transport.requests
		#expect(form(requests[0])["refresh_token"] == "rt1")
		#expect(requests[1].value(forHTTPHeaderField: "Authorization") == "Bearer new")
		#expect(try store.load()?.refreshToken == "rt2")
	}

	@Test func a401RefreshesOnceAndRetries() async throws {
		let store = InMemoryTokenStore(TokenSet(accessToken: "revoked", refreshToken: "rt1", expiresAt: .distantFuture))
		let transport = FakeTransport { request in
			if request.url?.path == "/api/auth/oauth2/token" { return (200, #"{"access_token":"new","expires_in":3600}"#) }
			return request.value(forHTTPHeaderField: "Authorization") == "Bearer new"
				? (200, meBody) : (401, #"{"error":"UNAUTHORIZED","message":"expired"}"#)
		}
		let client = APIClient(baseURL: base, store: store, transport: transport)
		#expect(try await client.orgs().count == 1)
		#expect(await transport.requests.count == 3)
	}

	@Test func overHTTPTheThreadIsReadAndRunWithoutASocket() async throws {
		let store = InMemoryTokenStore(TokenSet(accessToken: "at", refreshToken: nil, expiresAt: .distantFuture))
		let transport = FakeTransport { request in
			switch request.url?.path {
			case "/api/v1/agents/a1/connect-token": (200, #"{"token":"ct","agent":"hare-chat","name":"a1.u1"}"#)
			case "/agents/hare-chat/a1.u1/get-messages": (200, #"[{"id":"m1","role":"user","parts":[]}]"#)
			case "/api/v1/orgs/o1/agents/a1/runs": (200, #"{"requestId":"r","status":"completed","text":"Hi","output":null}"#)
			default: (404, "")
			}
		}
		let client = APIClient(baseURL: base, store: store, transport: transport, chatTransport: .http)
		#expect(try await client.openChat(orgId: "o1", agentId: "a1") is HTTPChatSocket)

		#expect(try await client.thread(orgId: "o1", agentId: "a1").count == 1)
		_ = try await client.thread(orgId: "o1", agentId: "a1")
		#expect(try await client.runAgent(orgId: "o1", agentId: "a1", prompt: "Hey", idempotencyKey: "k").text == "Hi")

		let requests = await transport.requests
		// One connect token serves both reads, which send it instead of the account's bearer token.
		#expect(requests.map { $0.url!.lastPathComponent } == ["connect-token", "get-messages", "get-messages", "runs"])
		#expect(requests[1].url?.absoluteString == "https://hare.test/agents/hare-chat/a1.u1/get-messages?hare_token=ct")
		#expect(requests[1].value(forHTTPHeaderField: "Authorization") == nil)
		#expect(JSONValue.parse(String(decoding: requests[3].httpBody!, as: UTF8.self))
			== ["prompt": "Hey", "thread": "main", "idempotencyKey": "k"])
	}

	@Test func aRefusedConnectTokenIsReplacedOnce() async throws {
		let store = InMemoryTokenStore(TokenSet(accessToken: "at", refreshToken: nil, expiresAt: .distantFuture))
		let transport = FakeTransport { request in
			request.url!.lastPathComponent == "connect-token"
				? (200, #"{"token":"ct","agent":"hare-chat","name":"a1.u1"}"#) : (403, "Forbidden")
		}
		let client = APIClient(baseURL: base, store: store, transport: transport, chatTransport: .http)
		await #expect(throws: APIError.self) { try await client.thread(orgId: "o1", agentId: "a1") }
		#expect(await transport.requests.count == 4)
	}

	@Test func aRefusedRefreshSignsOut() async throws {
		let store = InMemoryTokenStore(TokenSet(accessToken: "old", refreshToken: "rt1", expiresAt: .now))
		let transport = FakeTransport { _ in (400, #"{"error":"invalid_grant"}"#) }
		let invalidated = ClientFlag()
		let client = APIClient(baseURL: base, store: store, transport: transport)
		await client.setSessionInvalidatedHandler { Task { await invalidated.set() } }
		await #expect(throws: SignInError.notSignedIn) { try await client.orgs() }
		#expect(try store.load() == nil)
		for _ in 0..<200 {
			if await invalidated.value { break }
			try await Task.sleep(for: .milliseconds(5))
		}
		#expect(await invalidated.value)
	}

	@Test func transientRateLimitOrTimeoutRefreshKeepsTheSignIn() async throws {
		for status in [408, 429] {
			let store = InMemoryTokenStore(TokenSet(accessToken: "old", refreshToken: "rt1", expiresAt: .now))
			let transport = FakeTransport { _ in (status, #"{"error":"rate_limited","message":"Try again"}"#) }
			let invalidated = ClientFlag()
			let client = APIClient(baseURL: base, store: store, transport: transport)
			await client.setSessionInvalidatedHandler { Task { await invalidated.set() } }
			await #expect(throws: APIError.self) { try await client.orgs() }
			#expect(try store.load() != nil)
			await Task.yield()
			#expect(await !invalidated.value)
		}
	}

	@Test func aServerErrorKeepsTheSignIn() async throws {
		let store = InMemoryTokenStore(TokenSet(accessToken: "old", refreshToken: "rt1", expiresAt: .now))
		let transport = FakeTransport { _ in (503, "unavailable") }
		let client = APIClient(baseURL: base, store: store, transport: transport)
		await #expect(throws: APIError.self) { try await client.orgs() }
		#expect(try store.load() != nil)
	}

	@Test func apiErrorsCarryHaresMessage() async throws {
		let store = InMemoryTokenStore(TokenSet(accessToken: "at", refreshToken: nil, expiresAt: .distantFuture))
		let transport = FakeTransport { _ in (403, #"{"error":"FORBIDDEN","message":"Not a member of this organization."}"#) }
		let client = APIClient(baseURL: base, store: store, transport: transport)
		await #expect(throws: APIError.server(status: 403, error: "FORBIDDEN", message: "Not a member of this organization.")) {
			try await client.agents(orgId: "o2")
		}
		#expect(await transport.requests.first?.url?.absoluteString == "https://hare.test/api/v1/orgs/o2/agents")
	}

	@Test func activityAsksForTheOrgAndDays() async throws {
		let store = InMemoryTokenStore(TokenSet(accessToken: "at", refreshToken: nil, expiresAt: .distantFuture))
		let body = String(decoding: try JSONEncoder().encode(Activity(timeZone: "Europe/Paris")), as: UTF8.self)
		let transport = FakeTransport { _ in (200, body) }
		let client = APIClient(baseURL: base, store: store, transport: transport)
		let activity = try await client.activity(orgId: "o1", days: 7)
		#expect(activity.timeZone == "Europe/Paris")
		let request = try #require(await transport.requests.first)
		#expect(request.httpMethod == "GET")
		#expect(request.url?.absoluteString == "https://hare.test/api/v1/orgs/o1/activity?days=7")
	}

	@Test func connectTokenPostsToTheCanonicalAgentPath() async throws {
		let store = InMemoryTokenStore(TokenSet(accessToken: "at", refreshToken: nil, expiresAt: .distantFuture))
		let transport = FakeTransport { _ in (200, #"{"token":"t","agent":"hare-chat","name":"a1.u1"}"#) }
		let client = APIClient(baseURL: base, store: store, transport: transport)
		let token = try await client.connectToken(orgId: "o1", agentId: "a1")
		#expect(token.name == "a1.u1")
		let request = try #require(await transport.requests.first)
		#expect(request.httpMethod == "POST")
		#expect(request.url?.path == "/api/v1/agents/a1/connect-token")
		#expect(request.url?.path.contains("/orgs/") == false)

		_ = try await client.connectToken(agentId: "a1")
		#expect(await transport.requests.map(\.url?.path) == [
			"/api/v1/agents/a1/connect-token", "/api/v1/agents/a1/connect-token",
		])
	}

	@Test func saveVersionPostsTheDefinition() async throws {
		let store = InMemoryTokenStore(TokenSet(accessToken: "at", refreshToken: nil, expiresAt: .distantFuture))
		let transport = FakeTransport { _ in (200, #"{"versionId":"v","versionNumber":3}"#) }
		let client = APIClient(baseURL: base, store: store, transport: transport)
		let saved = try await client.saveVersion(orgId: "o1", agentId: "a1", definition: ["name": "N"])
		#expect(saved.versionNumber == 3)
		let request = try #require(await transport.requests.first)
		#expect(request.httpMethod == "POST")
		#expect(request.url?.path == "/api/v1/orgs/o1/agents/a1/versions")
		#expect(request.value(forHTTPHeaderField: "Content-Type") == "application/json")
		#expect(try JSONDecoder().decode(JSONValue.self, from: #require(request.httpBody)) == ["definition": ["name": "N"]])
	}

	@Test func deleteAccountDeletesMeAndClearsTokens() async throws {
		let store = InMemoryTokenStore(TokenSet(accessToken: "at", refreshToken: "rt", expiresAt: .distantFuture))
		let transport = FakeTransport { _ in (200, #"{"ok":true,"appleAccessRemains":true}"#) }
		let client = APIClient(baseURL: base, store: store, transport: transport)
		#expect(try await client.deleteAccount())
		let request = try #require(await transport.requests.first)
		#expect(request.httpMethod == "DELETE")
		#expect(request.url?.path == "/api/v1/me")
		#expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer at")
		#expect(try store.load() == nil)
		#expect(!(await client.hasSession()))
	}

	@Test func deleteAccountFailureKeepsTheSignIn() async throws {
		let store = InMemoryTokenStore(TokenSet(accessToken: "at", refreshToken: "rt", expiresAt: .distantFuture))
		let transport = FakeTransport { _ in (500, #"{"error":"INTERNAL","message":"Could not delete your account."}"#) }
		let client = APIClient(baseURL: base, store: store, transport: transport)
		let failure = await #expect(throws: DeletionUnanswered.self) {
			_ = try await client.deleteAccount()
		}
		#expect(
			failure?.underlying as? APIError
				== .server(status: 500, error: "INTERNAL", message: "Could not delete your account."))
		#expect(try store.load() != nil)
	}

	@Test func reportMessagePostsTheMessageAndConversationIds() async throws {
		let store = InMemoryTokenStore(TokenSet(accessToken: "at", refreshToken: nil, expiresAt: .distantFuture))
		let transport = FakeTransport { _ in
			(200, #"{"id":"r1","status":"open","messageId":"m1","conversationId":"a1","createdAt":"2026-12-24T00:00:00.000Z"}"#)
		}
		let client = APIClient(baseURL: base, store: store, transport: transport)
		let report = try await client.reportMessage(
			conversationId: "a1", messageId: "m1", reason: "other", details: "spam link")
		#expect(report.id == "r1")
		#expect(report.status == "open")
		let request = try #require(await transport.requests.first)
		#expect(request.httpMethod == "POST")
		#expect(request.url?.path == "/api/v1/reports")
		#expect(request.value(forHTTPHeaderField: "Content-Type") == "application/json")
		let body = try JSONDecoder().decode(JSONValue.self, from: #require(request.httpBody))
		#expect(body["messageId"] == .string("m1"))
		#expect(body["conversationId"] == .string("a1"))
		#expect(body["reason"] == .string("other"))
		#expect(body["details"] == .string("spam link"))
	}

	@Test func a401UsesTheRotatedTokensAlreadyInTheStore() async throws {
		let store = InMemoryTokenStore(TokenSet(accessToken: "old", refreshToken: "rt1", expiresAt: .distantFuture))
		let transport = FakeTransport { request in
			if request.url?.path == "/api/auth/oauth2/token" {
				return (200, #"{"access_token":"from-network","refresh_token":"rt-network","expires_in":3600}"#)
			}
			if request.value(forHTTPHeaderField: "Authorization") == "Bearer old" {
				// Another call already refreshed and saved while this one was in flight.
				try? store.save(TokenSet(accessToken: "fresh", refreshToken: "rt2", expiresAt: .distantFuture))
				return (401, #"{"error":"UNAUTHORIZED","message":"expired"}"#)
			}
			return (200, meBody)
		}
		let client = APIClient(baseURL: base, store: store, transport: transport)
		#expect(try await client.orgs().count == 1)
		let requests = await transport.requests
		#expect(requests.filter { $0.url?.path == "/api/auth/oauth2/token" }.count == 0)
		#expect(requests.count == 2)
		#expect(requests[1].value(forHTTPHeaderField: "Authorization") == "Bearer fresh")
	}

	@Test func aRefusedRefreshKeepsTokensRotatedByAnotherProcess() async throws {
		let store = InMemoryTokenStore(TokenSet(accessToken: "old", refreshToken: "rt1", expiresAt: .now))
		let transport = FakeTransport { request in
			if request.url?.path == "/api/auth/oauth2/token" {
				// Another process rotated before the refusal was handled.
				try? store.save(TokenSet(accessToken: "fresh", refreshToken: "rt2", expiresAt: .distantFuture))
				return (400, #"{"error":"invalid_grant"}"#)
			}
			return (200, meBody)
		}
		let invalidated = ClientFlag()
		let client = APIClient(baseURL: base, store: store, transport: transport)
		await client.setSessionInvalidatedHandler { Task { await invalidated.set() } }
		#expect(try await client.orgs().count == 1)
		let requests = await transport.requests
		#expect(requests.filter { $0.url?.path == "/api/auth/oauth2/token" }.count == 1)
		#expect(requests.last?.value(forHTTPHeaderField: "Authorization") == "Bearer fresh")
		#expect(try store.load()?.refreshToken == "rt2")
		await Task.yield()
		#expect(await !invalidated.value)
	}

	@Test func aRefusedRefreshRetriesOnceWithTheRotatedToken() async throws {
		let store = InMemoryTokenStore(TokenSet(accessToken: "old", refreshToken: "rt1", expiresAt: .now))
		let transport = FakeTransport { request in
			guard request.url?.path == "/api/auth/oauth2/token" else { return (200, meBody) }
			if form(request)["refresh_token"] == "rt1" {
				try? store.save(TokenSet(accessToken: "mid", refreshToken: "rt2", expiresAt: .now))
				return (400, #"{"error":"invalid_grant"}"#)
			}
			return (200, #"{"access_token":"new","refresh_token":"rt3","expires_in":3600}"#)
		}
		let client = APIClient(baseURL: base, store: store, transport: transport)
		#expect(try await client.orgs().count == 1)
		let requests = await transport.requests
		let tokenRequests = requests.filter { $0.url?.path == "/api/auth/oauth2/token" }
		#expect(tokenRequests.count == 2)
		#expect(form(tokenRequests[1])["refresh_token"] == "rt2")
		#expect(requests.last?.value(forHTTPHeaderField: "Authorization") == "Bearer new")
		#expect(try store.load()?.refreshToken == "rt3")
	}

	@Test func aRefusedRetryWithTheRotatedTokenSignsOut() async throws {
		let store = InMemoryTokenStore(TokenSet(accessToken: "old", refreshToken: "rt1", expiresAt: .now))
		let transport = FakeTransport { request in
			guard request.url?.path == "/api/auth/oauth2/token" else { return (200, meBody) }
			if form(request)["refresh_token"] == "rt1" {
				try? store.save(TokenSet(accessToken: "mid", refreshToken: "rt2", expiresAt: .now))
			}
			return (400, #"{"error":"invalid_grant"}"#)
		}
		let invalidated = ClientFlag()
		let client = APIClient(baseURL: base, store: store, transport: transport)
		await client.setSessionInvalidatedHandler { Task { await invalidated.set() } }
		await #expect(throws: SignInError.notSignedIn) { try await client.orgs() }
		let requests = await transport.requests
		#expect(requests.filter { $0.url?.path == "/api/auth/oauth2/token" }.count == 2)
		#expect(try store.load() == nil)
		for _ in 0..<200 {
			if await invalidated.value { break }
			try await Task.sleep(for: .milliseconds(5))
		}
		#expect(await invalidated.value)
	}

	@Test func aFailedSaveKeepsTheRenewedTokensInMemory() async throws {
		let store = FlakyTokenStore(TokenSet(accessToken: "old", refreshToken: "rt1", expiresAt: .now), saveFailures: 1)
		let transport = FakeTransport { request in
			request.url?.path == "/api/auth/oauth2/token"
				? (200, #"{"access_token":"new","refresh_token":"rt2","expires_in":3600}"#)
				: (200, meBody)
		}
		let client = APIClient(baseURL: base, store: store, transport: transport)
		#expect(try await client.orgs().count == 1)
		// The save failed, so the store still holds the old set.
		#expect(try store.load()?.refreshToken == "rt1")
		#expect(try await client.orgs().count == 1)
		let requests = await transport.requests
		#expect(requests.filter { $0.url?.path == "/api/auth/oauth2/token" }.count == 1)
		#expect(requests.last?.value(forHTTPHeaderField: "Authorization") == "Bearer new")
		#expect(try store.load()?.refreshToken == "rt2")
	}

	@Test func aFailedClearKeepsTheSessionSignedOut() async throws {
		let store = FlakyTokenStore(TokenSet(accessToken: "old", refreshToken: "rt1", expiresAt: .now), clearFailures: 1)
		let transport = FakeTransport { _ in (400, #"{"error":"invalid_grant"}"#) }
		let client = APIClient(baseURL: base, store: store, transport: transport)
		await #expect(throws: SignInError.notSignedIn) { try await client.orgs() }
		// The clear failed, so the dead token is still in the store.
		#expect(try store.load() != nil)
		await #expect(throws: SignInError.notSignedIn) { try await client.orgs() }
		#expect(!(await client.hasSession()))
		let requests = await transport.requests
		#expect(requests.filter { $0.url?.path == "/api/auth/oauth2/token" }.count == 1)
		#expect(requests.count == 1)
	}

	@Test func signOutClearsTheStore() async throws {
		let store = InMemoryTokenStore(TokenSet(accessToken: "at", refreshToken: "rt", expiresAt: .distantFuture))
		let client = APIClient(baseURL: base, store: store, transport: FakeTransport { _ in (200, "{}") })
		await client.signOut()
		#expect(!(await client.hasSession()))
	}

	@Test func appleSignInVerifiesThenExchangesWithTheNativeClient() async throws {
		let store = InMemoryTokenStore()
		let transport = FakeTransport(headers: { request in
			switch (request.url?.path, request.httpMethod) {
			case ("/api/auth/sign-in/social", "POST"):
				return (
					200,
					#"{"redirect":false,"token":"session","user":{"id":"u1","name":"Ada","email":"ada@example.com"}}"#,
					["Set-Cookie": "better-auth.session_token=signed.sig; Path=/; HttpOnly; SameSite=Lax"])
			case ("/api/auth/oauth2/authorize", "GET"):
				let state = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems?
					.first { $0.name == "state" }?.value ?? ""
				return (302, "", ["Location": "hare://oauth/callback?code=code1&state=\(state)"])
			case ("/api/auth/oauth2/token", "POST"):
				return (200, #"{"access_token":"at1","refresh_token":"rt1","expires_in":3600}"#, [:])
			default:
				return (404, "", [:])
			}
		})
		let client = APIClient(baseURL: base, store: store, transport: transport)
		try await client.signInWithApple(
			AppleSignInCredential(
				identityToken: "apple.id.token", authorizationCode: "apple-code", nonce: "raw-nonce", email: "ada@example.com",
				firstName: "Ada", lastName: "Lovelace"))

		let requests = await transport.requests
		#expect(requests.count == 3)
		let signIn = try #require(requests.first)
		#expect(signIn.url?.path == "/api/auth/sign-in/social")
		#expect(signIn.httpShouldHandleCookies == false)
		let body = try JSONDecoder().decode(JSONValue.self, from: #require(signIn.httpBody))
		#expect(body["provider"]?.string == "apple")
		#expect(body["idToken"]?["token"]?.string == "apple.id.token")
		#expect(body["idToken"]?["nonce"]?.string == "raw-nonce")
		#expect(body["additionalData"]?["authorizationCode"]?.string == "apple-code")
		#expect(body["idToken"]?["user"]?["name"]?["firstName"]?.string == "Ada")
		#expect(body["idToken"]?["user"]?["name"]?["lastName"]?.string == "Lovelace")

		let authorize = try #require(requests.dropFirst().first)
		#expect(authorize.url?.path == "/api/auth/oauth2/authorize")
		#expect(authorize.value(forHTTPHeaderField: "Cookie") == "better-auth.session_token=signed.sig")
		#expect(authorize.value(forHTTPHeaderField: "Accept") == nil)

		let tokenRequest = try #require(requests.last)
		let fields = form(tokenRequest)
		#expect(fields["grant_type"] == "authorization_code")
		#expect(fields["code"] == "code1")
		#expect(fields["client_id"] == "hare-apple")
		#expect(fields["resource"] == "https://hare.test/api/v1")
		let challenge = URLComponents(url: authorize.url!, resolvingAgainstBaseURL: false)?.queryItems?
			.first { $0.name == "code_challenge" }?.value
		#expect(PKCE(verifier: fields["code_verifier"] ?? "").challenge == challenge)
		#expect(try store.load()?.accessToken == "at1")
		#expect(await client.hasSession())
	}

	@Test func anAppleSignInRefusalSurfacesHaresReasonAndStoresNothing() async throws {
		let store = InMemoryTokenStore()
		let transport = FakeTransport { _ in
			(401, #"{"code":"FAILED_TO_GET_USER_INFO","message":"Failed to get user info"}"#)
		}
		let client = APIClient(baseURL: base, store: store, transport: transport)
		await #expect(throws: SignInError.denied("Failed to get user info")) {
			try await client.signInWithApple(AppleSignInCredential(identityToken: "apple.id.token"))
		}
		#expect(try store.load() == nil)
		#expect(await transport.requests.count == 1)
	}

	@Test func cookieHeaderParsesSecureCookieWithExpiresAndMultipleAttributes() throws {
		let response = try #require(
			HTTPURLResponse(
				url: base.appending(path: "api/auth/sign-in/social"),
				statusCode: 200,
				httpVersion: nil,
				headerFields: [
					"Set-Cookie":
						"__Secure-better-auth.session_token=signed.sig; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Path=/; HttpOnly; Secure; SameSite=Lax"
				]))
		#expect(OAuthFlow.cookieHeader(from: response) == "__Secure-better-auth.session_token=signed.sig")
	}

	@Test func appleSignInMapsAuthorizationErrors() {
		let canceled = NSError(domain: "com.apple.AuthenticationServices.AuthorizationError", code: 1001)
		#expect(AppleSignIn.mappedError(canceled) is CancellationError)

		let unknown = NSError(domain: "com.apple.AuthenticationServices.AuthorizationError", code: 1000)
		#expect(
			AppleSignIn.mappedError(unknown) as? SignInError
				== .tokenRequestFailed(
					"Sign in with Apple could not be completed. Make sure you are signed in to an Apple Account in Settings and try again."))

		let notInteractive = NSError(domain: "com.apple.AuthenticationServices.AuthorizationError", code: 1005)
		#expect(
			AppleSignIn.mappedError(notInteractive) as? SignInError
				== .tokenRequestFailed("Sign in with Apple requires user interaction."))
	}
}

private enum FlakyStoreError: Error { case save, clear }

/// An `InMemoryTokenStore` whose next saves/clears can be made to throw.
private final class FlakyTokenStore: TokenStore, @unchecked Sendable {
	private let lock = NSLock()
	private var tokens: TokenSet?
	private var saveFailuresRemaining: Int
	private var clearFailuresRemaining: Int

	init(_ tokens: TokenSet? = nil, saveFailures: Int = 0, clearFailures: Int = 0) {
		self.tokens = tokens
		saveFailuresRemaining = saveFailures
		clearFailuresRemaining = clearFailures
	}

	func load() throws -> TokenSet? {
		lock.lock()
		defer { lock.unlock() }
		return tokens
	}

	func save(_ tokens: TokenSet) throws {
		lock.lock()
		defer { lock.unlock() }
		if saveFailuresRemaining > 0 {
			saveFailuresRemaining -= 1
			throw FlakyStoreError.save
		}
		self.tokens = tokens
	}

	func clear() throws {
		lock.lock()
		defer { lock.unlock() }
		if clearFailuresRemaining > 0 {
			clearFailuresRemaining -= 1
			throw FlakyStoreError.clear
		}
		tokens = nil
	}
}

private actor ClientFlag {
	private(set) var value = false
	func set() { value = true }
}

private actor Captured {
	var url: URL?
	func set(_ url: URL) { self.url = url }
}

struct McpCatalogTests {
	@Test func mcpCatalogSendsQueryAndDecodesEntries() async throws {
		let store = InMemoryTokenStore()
		try store.save(TokenSet(accessToken: "at1", refreshToken: nil, expiresAt: .distantFuture))
		let transport = FakeTransport { request in
			#expect(request.url?.path == "/api/v1/mcp/catalog")
			let query = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []
			#expect(query.first { $0.name == "q" }?.value == "memory")
			#expect(query.first { $0.name == "limit" }?.value == "12")
			return (
				200,
				#"{"entries":[{"id":"openmemory","name":"openmemory","title":"OpenMemory","description":"Memory MCP","url":"https://openmemory.biermancollective.com/mcp","transport":"streamable-http","headers":[{"name":"Authorization","description":"Bearer token","isSecret":true,"isRequired":true}],"websiteUrl":null,"repositoryUrl":null,"source":"curated","requiresAuth":true,"category":"data"}],"degraded":false}"#
			)
		}
		let client = APIClient(baseURL: base, store: store, transport: transport)
		let response = try await client.mcpCatalog(query: "memory", limit: 12)
		#expect(response.degraded == false)
		#expect(response.entries.count == 1)
		#expect(response.entries[0].id == "openmemory")
		#expect(response.entries[0].headers.first?.name == "Authorization")
	}

	@Test func stubClientFiltersMcpCatalogByQuery() async throws {
		let client = StubHareClient(signedIn: true)
		let all = try await client.mcpCatalog()
		#expect(all.entries.count == 2)
		let filtered = try await client.mcpCatalog(query: "cirque")
		#expect(filtered.entries.map(\.id) == ["cirque"])
	}

	@Test func mcpCatalogOmitsBlankQueryUsesDefaultLimitAndDecodesDegraded() async throws {
		let store = InMemoryTokenStore()
		try store.save(TokenSet(accessToken: "at1", refreshToken: nil, expiresAt: .distantFuture))
		let transport = FakeTransport { request in
			let query = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []
			#expect(query.first { $0.name == "q" } == nil)
			#expect(query.first { $0.name == "limit" }?.value == "24")
			return (200, #"{"entries":[],"degraded":true}"#)
		}
		let client = APIClient(baseURL: base, store: store, transport: transport)
		let response = try await client.mcpCatalog(query: "  \n  ")
		#expect(response.degraded)
		#expect(response.entries.isEmpty)
	}

	@Test func concurrentOrgsAndCurrentUserCoalesceIntoSingleMeRequest() async throws {
		let store = InMemoryTokenStore()
		try store.save(TokenSet(accessToken: "at1", refreshToken: nil, expiresAt: .distantFuture))
		let transport = GatedMeTransport()
		let client = APIClient(baseURL: base, store: store, transport: transport)

		let orgsTask = Task { try await client.orgs() }
		let userTask = Task { try await client.currentUser() }
		while await transport.pendingCount < 1 { await Task.yield() }
		await transport.releaseAll()

		let (orgs, user) = try await (orgsTask.value, userTask.value)
		#expect(orgs.map(\.id) == ["org_1"])
		#expect(user?.id == "user_1")
		#expect(await transport.calls == 1)

		// A subsequent request after completion performs a fresh fetch.
		let againTask = Task { try await client.me() }
		while await transport.pendingCount < 1 { await Task.yield() }
		await transport.releaseAll()
		let again = try await againTask.value
		#expect(again.orgs.count == 1)
		#expect(await transport.calls == 2)
	}
}

private actor GatedMeTransport: HTTPTransport {
	private(set) var calls = 0
	private var waiters: [CheckedContinuation<Void, Never>] = []
	var pendingCount: Int { waiters.count }

	func releaseAll() {
		let current = waiters
		waiters.removeAll()
		for waiter in current { waiter.resume() }
	}

	func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
		calls += 1
		await withCheckedContinuation { waiters.append($0) }
		let body = #"{"user":{"id":"user_1","name":"Ada","email":"ada@example.com","image":null},"orgs":[{"id":"org_1","name":"Personal","slug":"personal","role":"owner"}]}"#
		let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
		return (Data(body.utf8), response)
	}
}
