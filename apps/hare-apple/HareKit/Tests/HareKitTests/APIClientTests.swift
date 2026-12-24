import Foundation
import Testing

@testable import HareKit

/// Answers requests from a script and records them.
private actor FakeTransport: HTTPTransport {
	typealias Handler = @Sendable (URLRequest) -> (Int, String)
	private var handler: Handler
	private(set) var requests: [URLRequest] = []

	init(_ handler: @escaping Handler) {
		self.handler = handler
	}

	func setHandler(_ handler: @escaping Handler) { self.handler = handler }

	nonisolated func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
		let (status, body) = await record(request)
		let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
		return (Data(body.utf8), response)
	}

	private func record(_ request: URLRequest) -> (Int, String) {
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

	@Test func aRefusedRefreshSignsOut() async throws {
		let store = InMemoryTokenStore(TokenSet(accessToken: "old", refreshToken: "rt1", expiresAt: .now))
		let transport = FakeTransport { _ in (400, #"{"error":"invalid_grant"}"#) }
		let client = APIClient(baseURL: base, store: store, transport: transport)
		await #expect(throws: SignInError.notSignedIn) { try await client.orgs() }
		#expect(try store.load() == nil)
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

	@Test func connectTokenPostsToTheAgent() async throws {
		let store = InMemoryTokenStore(TokenSet(accessToken: "at", refreshToken: nil, expiresAt: .distantFuture))
		let transport = FakeTransport { _ in (200, #"{"token":"t","agent":"hare-chat","name":"a1.u1"}"#) }
		let client = APIClient(baseURL: base, store: store, transport: transport)
		let token = try await client.connectToken(orgId: "o1", agentId: "a1")
		#expect(token.name == "a1.u1")
		let request = try #require(await transport.requests.first)
		#expect(request.httpMethod == "POST")
		#expect(request.url?.path == "/api/v1/orgs/o1/agents/a1/connect-token")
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
		let transport = FakeTransport { _ in (200, #"{"ok":true}"#) }
		let client = APIClient(baseURL: base, store: store, transport: transport)
		try await client.deleteAccount()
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
		await #expect(throws: APIError.server(status: 500, error: "INTERNAL", message: "Could not delete your account.")) {
			try await client.deleteAccount()
		}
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
	}

	@Test func signOutClearsTheStore() async throws {
		let store = InMemoryTokenStore(TokenSet(accessToken: "at", refreshToken: "rt", expiresAt: .distantFuture))
		let client = APIClient(baseURL: base, store: store, transport: FakeTransport { _ in (200, "{}") })
		await client.signOut()
		#expect(!(await client.hasSession()))
	}
}

private actor Captured {
	var url: URL?
	func set(_ url: URL) { self.url = url }
}
