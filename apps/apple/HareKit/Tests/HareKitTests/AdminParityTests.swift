import Foundation
import Testing

@testable import HareKit

private actor AdminFakeTransport: HTTPTransport {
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

private let adminTestBase = URL(string: "https://hare.test")!

private func makeAdminClient(handler: @escaping AdminFakeTransport.Handler) throws -> (APIClient, AdminFakeTransport) {
	let store = InMemoryTokenStore()
	try store.save(TokenSet(accessToken: "tok_admin", refreshToken: nil, expiresAt: .distantFuture))
	let transport = AdminFakeTransport(handler)
	let client = APIClient(baseURL: adminTestBase, store: store, transport: transport)
	return (client, transport)
}

struct AdminParityTests {
	@Test func isPlatformAdminCallsAdminMe() async throws {
		let (client, transport) = try makeAdminClient { request in
			if request.url?.path == "/api/v1/admin/me" {
				return (200, #"{"isPlatformAdmin":true}"#)
			}
			return (404, "{}")
		}
		let isAdmin = try await client.isPlatformAdmin()
		#expect(isAdmin)
		let requests = await transport.requests
		#expect(requests.first?.httpMethod == "GET")
	}

	@Test func adminOrgsAndReconcileRunsDecode() async throws {
		let (client, _) = try makeAdminClient { request in
			switch request.url?.path {
			case "/api/v1/admin/orgs":
				return (
					200,
					#"[{"id":"org_1","name":"Personal","slug":"personal","createdAt":1700000000000,"balanceMicroUsd":5000000,"dailyCapMicroUsd":null,"markupBps":10000,"voiceEnabled":true,"status":"active"}]"#
				)
			case "/api/v1/admin/reconcile-runs":
				return (
					200,
					#"[{"id":"rec_1","windowStart":1700000000000,"windowEnd":1700003600000,"organizationId":"org_1","organizationName":"Personal","ledgerBaseMicroUsd":1000,"gatewayMicroUsd":1000,"gatewayChecked":true,"balanceDriftMicroUsd":0,"status":"ok","at":1700003600000}]"#
				)
			default:
				return (404, "{}")
			}
		}

		let orgs = try await client.adminOrgs()
		#expect(orgs.count == 1)
		#expect(orgs.first?.name == "Personal")
		#expect(orgs.first?.balanceMicroUsd == 5_000_000)

		let runs = try await client.adminReconcileRuns()
		#expect(runs.count == 1)
		#expect(runs.first?.status == .ok)
	}

	@Test func adminMutationsEncodeExpectedBodies() async throws {
		let (client, transport) = try makeAdminClient { request in
			switch request.url?.path {
			case "/api/v1/admin/orgs/org_1/grant":
				return (200, #"{"posted":true,"microUsd":10000000,"ref":"grant:test"}"#)
			case "/api/v1/admin/orgs/org_1/caps":
				return (200, #"{"ok":true,"dailyCapMicroUsd":25000000,"markupBps":12500}"#)
			case "/api/v1/admin/orgs/org_1/status":
				return (200, #"{"ok":true,"status":"suspended"}"#)
			case "/api/v1/admin/orgs/org_1/voice":
				return (200, #"{"ok":true,"voiceEnabled":false}"#)
			default:
				return (404, "{}")
			}
		}

		let grant = try await client.grantOrgCredits(orgId: "org_1", amountUsd: "10.00", ref: "grant:test")
		#expect(grant.posted)
		#expect(grant.microUsd == 10_000_000)

		let caps = try await client.setOrgCaps(orgId: "org_1", dailyCapUsd: "25.00", markupBps: 12_500)
		#expect(caps.dailyCapMicroUsd == 25_000_000)
		#expect(caps.markupBps == 12_500)

		let suspended = try await client.setOrgSuspended(orgId: "org_1", suspended: true)
		#expect(suspended.status == .suspended)

		let voice = try await client.setOrgVoice(orgId: "org_1", enabled: false)
		#expect(!voice.voiceEnabled)

		let requests = await transport.requests
		#expect(requests.map(\.httpMethod) == ["POST", "PATCH", "PATCH", "PATCH"])
	}

	@Test func adminEdgeCasesClearDailyCapOmitRefAndDecodeDrift() async throws {
		let (client, transport) = try makeAdminClient { request in
			switch request.url?.path {
			case "/api/v1/admin/orgs/org_1/grant":
				return (200, #"{"posted":true,"microUsd":5000000,"ref":"auto"}"#)
			case "/api/v1/admin/orgs/org_1/caps":
				return (200, #"{"ok":true,"dailyCapMicroUsd":null,"markupBps":10000}"#)
			case "/api/v1/admin/reconcile-runs":
				return (
					200,
					#"[{"id":"rec_2","windowStart":1700000000000,"windowEnd":1700003600000,"organizationId":"org_1","organizationName":"Personal","ledgerBaseMicroUsd":2000,"gatewayMicroUsd":null,"gatewayChecked":false,"balanceDriftMicroUsd":-500,"status":"drift","at":1700003600000}]"#
				)
			default:
				return (404, "{}")
			}
		}

		let grant = try await client.grantOrgCredits(orgId: "org_1", amountUsd: "5.00")
		#expect(grant.microUsd == 5_000_000)

		let caps = try await client.setOrgCaps(orgId: "org_1", dailyCapUsd: nil, markupBps: 10_000)
		#expect(caps.dailyCapMicroUsd == nil)
		#expect(caps.markupBps == 10_000)

		let runs = try await client.adminReconcileRuns()
		#expect(runs.first?.status == .drift)
		#expect(runs.first?.gatewayChecked == false)
		#expect(runs.first?.gatewayMicroUsd == nil)
		#expect(runs.first?.balanceDriftMicroUsd == -500)

		let requests = await transport.requests
		#expect(requests.count == 3)
		let grantBody = try JSONSerialization.jsonObject(with: requests[0].httpBody ?? Data()) as? [String: Any]
		#expect(grantBody?["amountUsd"] as? String == "5.00")
		#expect(grantBody?["ref"] == nil)

		let capsBody = try JSONSerialization.jsonObject(with: requests[1].httpBody ?? Data()) as? [String: Any]
		#expect(capsBody?["dailyCapUsd"] is NSNull)
		#expect(capsBody?["markupBps"] as? Int == 10_000)
	}
}
