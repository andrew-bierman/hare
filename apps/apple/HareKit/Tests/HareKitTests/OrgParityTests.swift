import Foundation
import Testing

@testable import HareKit

private actor OrgFakeTransport: HTTPTransport {
	typealias Handler = @Sendable (URLRequest) -> (Int, String)
	private let handler: Handler
	private(set) var requests: [URLRequest] = []

	init(_ handler: @escaping Handler) {
		self.handler = handler
	}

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

private let testBase = URL(string: "https://hare.test")!

private func makeClient(handler: @escaping OrgFakeTransport.Handler) throws -> (APIClient, OrgFakeTransport) {
	let store = InMemoryTokenStore()
	try store.save(TokenSet(accessToken: "tok_test", refreshToken: nil, expiresAt: .distantFuture))
	let transport = OrgFakeTransport(handler)
	let client = APIClient(baseURL: testBase, store: store, transport: transport)
	return (client, transport)
}

struct OrgParityTests {
	// MARK: - Decoding

	@Test func decodesMembersAndInvites() throws {
		let json = """
			{
				"role": "owner",
				"organizationId": "org_1",
				"members": [
					{ "id": "m1", "userId": "u1", "role": "owner", "name": "Ada", "email": "ada@example.com", "image": null }
				],
				"invitations": [
					{ "id": "inv_1", "role": "member", "expiresAt": "2027-01-01T00:00:00.000Z" }
				]
			}
			"""
		let decoded = try JSONDecoder().decode(MembersAndInvitesResponse.self, from: Data(json.utf8))
		#expect(decoded.role == .owner)
		#expect(decoded.organizationId == "org_1")
		#expect(decoded.members.count == 1)
		#expect(decoded.members[0].image == nil)
		#expect(decoded.invitations.count == 1)
		#expect(decoded.invitations[0].id == "inv_1")
	}

	@Test func decodesUsageSummaryDailyAndLedger() throws {
		let summaryJson = """
			{
				"organizationId": "org_1",
				"mode": "self",
				"balanceMicroUsd": 5000000,
				"dailyCapMicroUsd": null,
				"markupBps": 10000,
				"voiceEnabled": false,
				"status": "active",
				"timezone": "America/New_York",
				"canManageTimezone": true,
				"todayStartMs": 1766707200000,
				"todayOrgSpendMicroUsd": 125000,
				"todayByAgent": [
					{ "agentId": "a1", "agentName": "Bot", "spendMicroUsd": 125000 }
				]
			}
			"""
		let summary = try JSONDecoder().decode(UsageSummary.self, from: Data(summaryJson.utf8))
		#expect(summary.mode == .selfHosted)
		#expect(summary.dailyCapMicroUsd == nil)
		#expect(summary.voiceEnabled == false)
		#expect(summary.todayByAgent.first?.agentName == "Bot")

		let dailyJson = """
			{
				"timeZone": "UTC",
				"days": [{ "date": "2026-12-26", "spendMicroUsd": 125000 }],
				"turnsToday": 4,
				"lastActivityByAgent": { "a1": 1766750000000 }
			}
			"""
		let daily = try JSONDecoder().decode(DailySpendResponse.self, from: Data(dailyJson.utf8))
		#expect(daily.turnsToday == 4)
		#expect(daily.days.first?.spendMicroUsd == 125000)
		#expect(daily.lastActivityByAgent["a1"] == 1_766_750_000_000)

		let ledgerJson = """
			{
				"items": [{
					"id": "l1",
					"kind": "charge",
					"microUsd": -1500,
					"baseMicroUsd": 1500,
					"ref": "turn:1",
					"agentId": "a1",
					"agentName": "Bot",
					"turnId": "t1",
					"step": 1,
					"meter": "chat",
					"model": "openai/gpt-4o",
					"fallback": false,
					"credential": "byok",
					"costSource": "provider",
					"adjusts": null,
					"at": 1766750000000
				}],
				"total": 1,
				"page": 0,
				"pageSize": 25
			}
			"""
		let ledger = try JSONDecoder().decode(LedgerEntriesResponse.self, from: Data(ledgerJson.utf8))
		#expect(ledger.items.count == 1)
		#expect(ledger.items[0].kind == .charge)
		#expect(ledger.items[0].credential == "byok")
	}

	@Test func decodesProviderKeysAndTestResult() throws {
		let keysJson = """
			[{
				"id": "k1",
				"organizationId": "org_1",
				"provider": "cfgateway",
				"last4": "9876",
				"gatewayId": "gw-1",
				"baseUrl": "https://gateway.ai.cloudflare.com/v1/acct/gw-1/compat",
				"status": "active",
				"verifiedAt": null,
				"rotatedAt": null,
				"createdBy": "u1",
				"createdAt": "2026-12-26T00:00:00.000Z",
				"updatedAt": "2026-12-26T00:00:00.000Z"
			}]
			"""
		let keys = try JSONDecoder().decode([OrgProviderKey].self, from: Data(keysJson.utf8))
		#expect(keys.count == 1)
		#expect(keys[0].provider == "cfgateway")
		#expect(keys[0].gatewayId == "gw-1")

		let testJson = """
			{ "ok": false, "reason": "invalid", "detail": "Unauthorized" }
			"""
		let testRes = try JSONDecoder().decode(TestOrgProviderKeyResult.self, from: Data(testJson.utf8))
		#expect(!testRes.ok)
		#expect(testRes.reason == "invalid")
		#expect(testRes.detail == "Unauthorized")
	}

	// MARK: - APIClient HTTP routing

	@Test func apiClientRoutesMembersUsageAndByokRequests() async throws {
		let (client, transport) = try makeClient { req in
			let path = req.url!.path
			if path.hasSuffix("/members") {
				return (200, #"{"role":"owner","organizationId":"org_1","members":[],"invitations":[]}"#)
			}
			if path.hasSuffix("/invites") && req.httpMethod == "POST" {
				return (200, #"{"id":"inv_1","organizationId":"org_1","role":"member","status":"pending","expiresAt":"2027-01-01T00:00:00Z"}"#)
			}
			if path.contains("/invites/") && req.httpMethod == "DELETE" {
				return (200, #"{"id":"inv_1","status":"canceled"}"#)
			}
			if path.hasSuffix("/usage/timezone") {
				return (200, #"{"timezone":"America/Chicago"}"#)
			}
			if path.hasSuffix("/provider-keys/openai") && req.httpMethod == "PUT" {
				return (200, #"{"id":"k1","organizationId":"org_1","provider":"openai","last4":"1234","gatewayId":null,"baseUrl":null,"status":"active","verifiedAt":null,"rotatedAt":null,"createdBy":"u1","createdAt":"2026-12-26T00:00:00Z","updatedAt":"2026-12-26T00:00:00Z"}"#)
			}
			if path.hasSuffix("/provider-keys/openai/test") {
				return (200, #"{"ok":true}"#)
			}
			if path.hasSuffix("/provider-keys/openai") && req.httpMethod == "DELETE" {
				return (200, #"{"provider":"openai","deleted":true}"#)
			}
			return (404, #"{"error":"NOT_FOUND","message":"Not found"}"#)
		}

		_ = try await client.membersAndInvites(orgId: "org_1")
		_ = try await client.createInviteLink(orgId: "org_1")
		_ = try await client.revokeInvite(orgId: "org_1", invitationId: "inv_1")
		let tz = try await client.setOrgTimezone(orgId: "org_1", timezone: "America/Chicago")
		#expect(tz.timezone == "America/Chicago")
		_ = try await client.addProviderKey(
			orgId: "org_1", provider: "openai", input: OrgProviderKeyInput(apiKey: "sk-test-1234"))
		let testRes = try await client.testProviderKey(orgId: "org_1", provider: "openai")
		#expect(testRes.ok)
		let delRes = try await client.deleteProviderKey(orgId: "org_1", provider: "openai")
		#expect(delRes.deleted)

		let paths = await transport.requests.map { "\($0.httpMethod ?? "") \($0.url!.path)" }
		#expect(paths == [
			"GET /api/v1/orgs/org_1/members",
			"POST /api/v1/orgs/org_1/invites",
			"DELETE /api/v1/orgs/org_1/invites/inv_1",
			"PATCH /api/v1/orgs/org_1/usage/timezone",
			"PUT /api/v1/orgs/org_1/provider-keys/openai",
			"POST /api/v1/orgs/org_1/provider-keys/openai/test",
			"DELETE /api/v1/orgs/org_1/provider-keys/openai",
		])
	}

	// MARK: - Price & Redaction

	@Test func priceFormatsNegativeAndSignedAmounts() {
		#expect(Price.usd(-250_000) == "-$0.25")
		#expect(Price.usd(-1500) == "-$0.0015")
		#expect(Price.signedUsd(10_000_000) == "+$10.00")
		#expect(Price.signedUsd(-140_000) == "-$0.14")
		#expect(Price.signedUsd(0) == "$0.00")
	}

	@Test func providerKeyInputRedactsSecrets() {
		let input = OrgProviderKeyInput(apiKey: "sk-secret-key", gatewayToken: "cf-tok-999")
		let redacted = input.redact("Rejected sk-secret-key and cf-tok-999")
		#expect(redacted == "Rejected [redacted] and [redacted]")
	}

	// MARK: - AppModel & StubHareClient

	@Test @MainActor func appModelLoadsAndMutatesMembersUsageAndProviderKeys() async throws {
		let model = AppModel(client: StubHareClient())
		await model.signIn(using: { _, _ in throw CancellationError() })

		await model.loadMembers()
		#expect(model.membersData?.members.count == 2)
		#expect(model.membersData?.invitations.count == 1)

		let created = try await model.createInviteLink()
		#expect(model.membersData?.invitations.count == 2)
		try await model.revokeInvite(id: created.id)
		#expect(model.membersData?.invitations.count == 1)

		await model.loadUsage()
		#expect(model.usageSummary?.balanceMicroUsd == 12_450_000)
		#expect(model.dailySpend?.turnsToday == 12)
		#expect(model.ledgerEntries?.items.count == 2)

		try await model.setOrgTimezone("Europe/London")
		#expect(model.usageSummary?.timezone == "Europe/London")

		await model.loadProviderKeys()
		#expect(model.providerKeys.count == 2)

		_ = try await model.addProviderKey(
			provider: "anthropic", input: OrgProviderKeyInput(apiKey: "sk-ant-9999"))
		#expect(model.providerKeys.contains { $0.provider == "anthropic" && $0.last4 == "9999" })

		_ = try await model.rotateProviderKey(
			provider: "anthropic", input: OrgProviderKeyInput(apiKey: "sk-ant-1111"))
		#expect(model.providerKeys.contains { $0.provider == "anthropic" && $0.last4 == "1111" })

		let testResult = try await model.testProviderKey(provider: "anthropic")
		#expect(testResult.ok)

		try await model.deleteProviderKey(provider: "anthropic")
		#expect(!model.providerKeys.contains { $0.provider == "anthropic" })
	}

	@Test @MainActor func switchingOrgsScopesMembersUsageAndProviderKeys() async {
		let model = AppModel(client: StubHareClient())
		await model.signIn(using: { _, _ in throw CancellationError() })

		await model.loadMembers()
		await model.loadUsage()
		await model.loadProviderKeys()
		#expect(model.membersData != nil)
		#expect(model.usageSummary != nil)
		#expect(!model.providerKeys.isEmpty)

		model.selectedOrgID = "org_team"
		#expect(model.membersData == nil)
		#expect(model.usageSummary == nil)
		#expect(model.providerKeys.isEmpty)
	}

	@Test func priceFormatsZeroAndSubCentMicroUsd() {
		#expect(Price.usd(0) == "$0.00")
		#expect(Price.usd(9_900) == "$0.0099")
		#expect(Price.usd(10_000) == "$0.01")
		#expect(Price.usd(500) == "$0.0005")
		#expect(Price.usd(1_234_560_000) == "$1,234.56")

		let millionContext = CatalogModel(
			id: "m", label: "M", price: ["input": 600_000, "output": 2_500_000], contextWindow: 1_500_000)
		#expect(Price.chat(millionContext) == "$0.60 in · $2.50 out / 1M tokens · 1.5M context")

		let exactMillion = CatalogModel(id: "m2", label: "M2", contextWindow: 2_000_000)
		#expect(Price.chat(exactMillion) == "2M context")

		let voiceEmpty = CatalogModel(id: "v", label: "V")
		#expect(Price.voice(voiceEmpty) == "Price not listed")
	}
}
