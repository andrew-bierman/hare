import Foundation
import Testing

@testable import HareKit

private actor AccountParityTransport: HTTPTransport {
	typealias Handler = @Sendable (URLRequest) -> (Int, String)
	private let handler: Handler
	private(set) var requests: [URLRequest] = []

	init(_ handler: @escaping Handler) {
		self.handler = handler
	}

	nonisolated func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
		let (status, body) = await record(request)
		let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: [:])!
		return (Data(body.utf8), response)
	}

	private func record(_ request: URLRequest) -> (Int, String) {
		requests.append(request)
		return handler(request)
	}
}

private let parityBaseURL = URL(string: "https://hare.test")!

@Suite("Wave 2F Account Connected Apps & Invite Deep Links")
struct AccountParityTests {
	@Test("InviteDeepLink parses custom-scheme and universal invite URLs and rejects unrelated paths")
	func inviteDeepLinkParsing() {
		#expect(InviteDeepLink.invitationID(from: URL(string: "hare://invite/inv_abc123")!) == "inv_abc123")
		#expect(InviteDeepLink.invitationID(from: URL(string: "hare:///invite/inv_abc123")!) == "inv_abc123")
		#expect(
			InviteDeepLink.invitationID(
				from: URL(string: "https://hare.biermancollective.com/invite/inv_xyz789?ref=email#join")!
			) == "inv_xyz789"
		)
		#expect(
			InviteDeepLink.invitationID(
				from: URL(string: "https://hare.biermancollective.com/invite/inv_xyz789/")!
			) == "inv_xyz789"
		)

		#expect(InviteDeepLink.invitationID(from: URL(string: "hare://oauth/callback?code=c1&state=s1")!) == nil)
		#expect(InviteDeepLink.invitationID(from: URL(string: "https://hare.biermancollective.com/agents/a1")!) == nil)
		#expect(InviteDeepLink.invitationID(from: URL(string: "https://hare.biermancollective.com/invite/a/b")!) == nil)
		#expect(InviteDeepLink.invitationID(from: URL(string: "hare://invite/..")!) == nil)
		#expect(InviteDeepLink.invitationID(from: URL(string: "mailto:test@example.com")!) == nil)

		#expect(InviteDeepLink.invitationID(fromInput: "  inv_raw_42  ") == "inv_raw_42")
		#expect(
			InviteDeepLink.invitationID(fromInput: " https://hare.biermancollective.com/invite/inv_pasted ")
				== "inv_pasted"
		)
		#expect(InviteDeepLink.invitationID(fromInput: "   ") == nil)
		#expect(InviteDeepLink.invitationID(fromInput: "../escape") == nil)
		#expect(InviteDeepLink.invitationID(fromInput: "has spaces") == nil)
	}

	@Test("ConnectedOAuthApp display name and scope labels match web catalog")
	func connectedOAuthAppFormatting() {
		let named = ConnectedOAuthApp(
			consentId: "c1", clientId: "client-1", clientName: "Claude Desktop",
			scopes: ["hare:read", "hare:write", "hare:admin", "custom:scope"],
			createdAt: "2026-12-20T00:00:00.000Z", updatedAt: "2026-12-26T00:00:00.000Z"
		)
		let unnamed = ConnectedOAuthApp(
			consentId: "c2", clientId: "client-raw", clientName: "   ",
			createdAt: "2026-12-20T00:00:00.000Z", updatedAt: "2026-12-26T00:00:00.000Z"
		)
		#expect(named.displayName == "Claude Desktop")
		#expect(unnamed.displayName == "client-raw")
		#expect(ConnectedOAuthApp.scopeLabel("hare:read") == "Read your workspace")
		#expect(ConnectedOAuthApp.scopeLabel("hare:write") == "Make changes")
		#expect(ConnectedOAuthApp.scopeLabel("hare:admin") == "Platform administration")
		#expect(ConnectedOAuthApp.scopeLabel("custom:scope") == "custom:scope")
	}

	@Test("APIClient calls GET/DELETE /api/v1/me/connected-apps and POST /api/v1/invites/:id/accept")
	func apiClientConnectedAppsAndAcceptInvite() async throws {
		let store = InMemoryTokenStore(
			TokenSet(accessToken: "tok_access", refreshToken: "tok_refresh", expiresAt: .distantFuture)
		)

		let transport = AccountParityTransport { request in
			let method = request.httpMethod ?? "GET"
			let path = request.url?.path ?? ""
			switch (method, path) {
			case ("GET", "/api/v1/me/connected-apps"):
				return (
					200,
					"""
					{"apps":[{"consentId":"consent_1","clientId":"claude-desktop","clientName":"Claude Desktop","clientUri":"https://claude.ai","clientIcon":null,"clientDisabled":false,"scopes":["hare:read","hare:write"],"organizationId":"org_1","organizationName":"Personal","createdAt":"2026-12-20T12:00:00.000Z","updatedAt":"2026-12-26T18:30:00.000Z"}]}
					"""
				)
			case ("DELETE", "/api/v1/me/connected-apps/consent_1"):
				return (200, #"{"revoked":true,"consentId":"consent_1"}"#)
			case ("POST", "/api/v1/invites/inv_join_1/accept"):
				return (200, #"{"organizationId":"org_team_2","role":"member"}"#)
			default:
				return (404, #"{"error":"NOT_FOUND","message":"Unexpected route"}"#)
			}
		}

		let client = APIClient(baseURL: parityBaseURL, store: store, transport: transport)
		let apps = try await client.connectedApps()
		#expect(apps.count == 1)
		#expect(apps[0].consentId == "consent_1")
		#expect(apps[0].displayName == "Claude Desktop")
		#expect(apps[0].scopes == ["hare:read", "hare:write"])
		#expect(apps[0].organizationName == "Personal")

		let revoked = try await client.revokeConnectedApp(consentId: "consent_1")
		#expect(revoked == RevokedConnectedOAuthAppResponse(revoked: true, consentId: "consent_1"))

		let accepted = try await client.acceptInvite(invitationId: "inv_join_1")
		#expect(accepted == AcceptedInviteResponse(organizationId: "org_team_2", role: .member))

		let requests = await transport.requests
		#expect(requests.map { "\($0.httpMethod ?? "GET") \($0.url?.path ?? "")" } == [
			"GET /api/v1/me/connected-apps",
			"DELETE /api/v1/me/connected-apps/consent_1",
			"POST /api/v1/invites/inv_join_1/accept",
		])
	}

	@Test("AppModel loads/revokes connected apps and preserves queued invite deep links across sign-in")
	@MainActor
	func appModelConnectedAppsAndInviteFlow() async throws {
		let stub = StubHareClient(signedIn: false)
		let model = AppModel(client: stub, webURL: parityBaseURL)

		// Opening an invite deep link while signed out queues it; unrelated URLs are ignored.
		#expect(model.handleIncomingURL(URL(string: "hare://oauth/callback?code=c1&state=s1")!) == false)
		#expect(model.pendingInviteID == nil)
		#expect(model.handleIncomingURL(URL(string: "hare://invite/inv_team99")!) == true)
		#expect(model.pendingInviteID == "inv_team99")

		await model.enterDemoMode()
		#expect(model.pendingInviteID == "inv_team99")

		await model.loadConnectedApps()
		#expect(model.hasLoadedConnectedApps)
		#expect(model.connectedApps.count == 1)
		#expect(model.connectedApps[0].consentId == "consent_stub_1")

		try await model.revokeConnectedApp(consentId: "consent_stub_1")
		#expect(model.connectedApps.isEmpty)

		let accepted = try await model.acceptInvite(invitationId: "inv_team99")
		#expect(accepted.organizationId == "org_invited_inv_team99")
		#expect(accepted.role == .member)
		#expect(model.pendingInviteID == nil)
		#expect(model.selectedOrgID == accepted.organizationId)
		#expect(model.orgs.contains(where: { $0.id == accepted.organizationId }))

		await model.signOut()
		#expect(model.connectedApps.isEmpty)
		#expect(model.hasLoadedConnectedApps == false)
		#expect(model.linkedAccounts.isEmpty)
		#expect(model.hasLoadedLinkedAccounts == false)
	}

	@Test("APIClient and AppModel load and unlink linked sign-in methods")
	@MainActor
	func linkedAccountsFlow() async throws {
		let store = InMemoryTokenStore(
			TokenSet(accessToken: "tok_access", refreshToken: "tok_refresh", expiresAt: .distantFuture)
		)
		let transport = AccountParityTransport { request in
			let method = request.httpMethod ?? "GET"
			let path = request.url?.path ?? ""
			switch (method, path) {
			case ("GET", "/api/v1/me/linked-accounts"):
				return (
					200,
					"""
					{"accounts":[{"id":"acc_1","providerId":"github","accountId":"123","createdAt":"2026-12-01T10:00:00.000Z","updatedAt":"2026-12-01T10:00:00.000Z"},{"id":"acc_2","providerId":"apple","accountId":"456","createdAt":"2026-12-02T10:00:00.000Z","updatedAt":"2026-12-02T10:00:00.000Z"}]}
					"""
				)
			case ("DELETE", "/api/v1/me/linked-accounts/acc_2"):
				return (200, #"{"unlinked":true,"accountId":"acc_2"}"#)
			default:
				return (404, #"{"error":"NOT_FOUND","message":"Unexpected route"}"#)
			}
		}

		let client = APIClient(baseURL: parityBaseURL, store: store, transport: transport)
		let accounts = try await client.linkedAccounts()
		#expect(accounts.count == 2)
		#expect(accounts[0].providerDisplayName == "GitHub")
		#expect(accounts[1].providerDisplayName == "Apple")

		let unlinked = try await client.unlinkAccount(accountId: "acc_2")
		#expect(unlinked == UnlinkedAccountResponse(unlinked: true, accountId: "acc_2"))

		let stub = StubHareClient(signedIn: true)
		let model = AppModel(client: stub, webURL: parityBaseURL)
		await model.enterDemoMode()
		await model.loadLinkedAccounts()
		#expect(model.hasLoadedLinkedAccounts)
		#expect(model.linkedAccounts.count == 2)

		try await model.unlinkAccount(accountId: "acc_stub_apple")
		#expect(model.linkedAccounts.count == 1)
		#expect(model.linkedAccounts[0].providerId == "github")
	}

	@Test("LinkedAccount.providerDisplayName falls back cleanly for unknown providers")
	func linkedAccountUnknownProviderDisplayName() {
		let custom = LinkedAccount(
			id: "acc_3",
			providerId: "okta",
			accountId: "789",
			createdAt: "2026-12-03T10:00:00.000Z",
			updatedAt: "2026-12-03T10:00:00.000Z"
		)
		#expect(custom.providerDisplayName == "Okta")
	}
}
