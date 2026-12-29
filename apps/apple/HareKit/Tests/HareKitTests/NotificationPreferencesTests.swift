import Foundation
import Testing

@testable import HareKit

private actor NotificationTransport: HTTPTransport {
	typealias Handler = @Sendable (URLRequest) async throws -> (Int, String)
	private let handler: Handler
	private(set) var requests: [URLRequest] = []

	init(_ handler: @escaping Handler) {
		self.handler = handler
	}

	nonisolated func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
		let (status, body) = try await respond(request)
		let response = HTTPURLResponse(
			url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
		return (Data(body.utf8), response)
	}

	private func respond(_ request: URLRequest) async throws -> (Int, String) {
		requests.append(request)
		return try await handler(request)
	}
}

private let notificationsBase = URL(string: "https://hare.test")!

private func makeNotificationsClient(
	_ handler: @escaping NotificationTransport.Handler
) throws -> (APIClient, NotificationTransport) {
	let store = InMemoryTokenStore()
	try store.save(TokenSet(accessToken: "tok_notifications", refreshToken: nil, expiresAt: .distantFuture))
	let transport = NotificationTransport(handler)
	let client = APIClient(baseURL: notificationsBase, store: store, transport: transport)
	return (client, transport)
}

private actor FakeNotificationsBackend {
	private var devices: [PushDevice] = []
	private var preferences = NotificationPreferences.defaults

	func handle(_ request: URLRequest) throws -> (Int, String) {
		let path = request.url?.path ?? ""
		let method = request.httpMethod ?? "GET"
		switch (method, path) {
		case ("GET", "/api/v1/me/push-devices"):
			return (200, try Self.encode(PushDevicesResponse(devices: devices)))
		case ("POST", "/api/v1/me/push-devices"):
			guard let body = request.httpBody else {
				return (400, #"{"error":"BAD_REQUEST","message":"Missing body."}"#)
			}
			let input = try JSONDecoder().decode(RegisterPushDeviceRequest.self, from: body)
			if let existing = devices.first(where: { $0.token == input.token }) {
				let refreshed = PushDevice(
					id: existing.id, token: input.token, platform: input.platform,
					createdAt: existing.createdAt, updatedAt: "2026-12-29T00:00:00.000Z")
				devices.removeAll { $0.id == existing.id }
				devices.append(refreshed)
				return (200, try Self.encode(refreshed))
			}
			let device = PushDevice(
				id: "pd_\(devices.count + 1)", token: input.token, platform: input.platform,
				createdAt: "2026-12-28T00:00:00.000Z", updatedAt: "2026-12-28T00:00:00.000Z")
			devices.append(device)
			return (200, try Self.encode(device))
		case ("DELETE", "/api/v1/me/push-devices"):
			guard let body = request.httpBody,
				let payload = try JSONSerialization.jsonObject(with: body) as? [String: String],
				let token = payload["token"]
			else {
				return (400, #"{"error":"BAD_REQUEST","message":"Missing token."}"#)
			}
			let before = devices.count
			devices.removeAll { $0.token == token }
			return (200, try Self.encode(DeletePushDeviceResponse(deleted: devices.count < before)))
		case ("GET", "/api/v1/me/notification-preferences"):
			return (200, try Self.encode(preferences))
		case ("PUT", "/api/v1/me/notification-preferences"):
			guard let body = request.httpBody else {
				return (400, #"{"error":"BAD_REQUEST","message":"Missing body."}"#)
			}
			let update = try JSONDecoder().decode(NotificationPreferencesUpdate.self, from: body)
			preferences = preferences.setting(
				runCompleted: update.runCompleted,
				approvalRequired: update.approvalRequired,
				scheduledTaskFailed: update.scheduledTaskFailed,
				quietHoursEnabled: update.quietHoursEnabled)
			return (200, try Self.encode(preferences))
		default:
			return (404, #"{"error":"NOT_FOUND","message":"Not found."}"#)
		}
	}

	private static func encode<T: Encodable>(_ value: T) throws -> String {
		String(decoding: try JSONEncoder().encode(value), as: UTF8.self)
	}
}

@Suite("APNs Push Devices & Notification Preferences")
struct NotificationPreferencesTests {
	@Test func decodesPushDeviceAndPreferences() throws {
		let deviceJSON = """
			{
				"id": "pd_1",
				"token": "abcdef1234567890abcdef",
				"platform": "ios",
				"createdAt": "2026-12-28T00:00:00.000Z",
				"updatedAt": "2026-12-28T00:00:00.000Z"
			}
			"""
		let device = try JSONDecoder().decode(PushDevice.self, from: Data(deviceJSON.utf8))
		#expect(device.id == "pd_1")
		#expect(device.platform == .ios)
		#expect(device.platform.displayName == "iPhone")
		#expect(device.shortToken == "abcdef…cdef")
		#expect(PushDevice.Platform.allCases == [.ios, .macos, .watchos])

		let prefsJSON = """
			{
				"runCompleted": false,
				"approvalRequired": true,
				"scheduledTaskFailed": false,
				"quietHoursEnabled": true
			}
			"""
		let preferences = try JSONDecoder().decode(NotificationPreferences.self, from: Data(prefsJSON.utf8))
		#expect(preferences.runCompleted == false)
		#expect(preferences.quietHoursEnabled == true)
		#expect(NotificationPreferences.defaults.runCompleted == true)
		#expect(NotificationPreferences.defaults.quietHoursEnabled == false)
		#expect(preferences.setting(approvalRequired: false).approvalRequired == false)
		#expect(preferences.setting(approvalRequired: false).runCompleted == false)
	}

	@Test func registersListsRefreshesAndDeletesDevices() async throws {
		let backend = FakeNotificationsBackend()
		let (client, transport) = try makeNotificationsClient { request in
			try await backend.handle(request)
		}

		#expect(try await client.pushDevices().isEmpty)

		let token = String(repeating: "a", count: 64)
		let registered = try await client.registerPushDevice(token: token, platform: .ios)
		#expect(registered.token == token)
		#expect(registered.platform == .ios)

		let refreshed = try await client.registerPushDevice(token: token, platform: .macos)
		#expect(refreshed.id == registered.id)
		#expect(refreshed.platform == .macos)

		let listed = try await client.pushDevices()
		#expect(listed.count == 1)
		#expect(listed[0].platform == .macos)

		let deleted = try await client.unregisterPushDevice(token: token)
		#expect(deleted.deleted)
		#expect(try await client.pushDevices().isEmpty)

		let requests = await transport.requests
		#expect(requests.allSatisfy { $0.value(forHTTPHeaderField: "Authorization") == "Bearer tok_notifications" })
		#expect(requests.map { $0.url?.path } == [
			"/api/v1/me/push-devices",
			"/api/v1/me/push-devices",
			"/api/v1/me/push-devices",
			"/api/v1/me/push-devices",
			"/api/v1/me/push-devices",
			"/api/v1/me/push-devices",
		])
		#expect(requests.map { $0.httpMethod } == ["GET", "POST", "POST", "GET", "DELETE", "GET"])
	}

	@Test func getsAndUpdatesPreferences() async throws {
		let backend = FakeNotificationsBackend()
		let (client, transport) = try makeNotificationsClient { request in
			try await backend.handle(request)
		}

		let initial = try await client.notificationPreferences()
		#expect(initial == .defaults)

		let updated = try await client.updateNotificationPreferences(
			NotificationPreferences(
				runCompleted: false, approvalRequired: false,
				scheduledTaskFailed: false, quietHoursEnabled: true))
		#expect(updated.runCompleted == false)
		#expect(updated.scheduledTaskFailed == false)
		#expect(updated.quietHoursEnabled == true)

		let fetched = try await client.getNotificationPreferences()
		#expect(fetched == updated)

		let requests = await transport.requests
		#expect(requests.map { $0.httpMethod } == ["GET", "PUT", "GET"])
		#expect(requests.allSatisfy { $0.url?.path == "/api/v1/me/notification-preferences" })
	}

	@Test func mapsServerErrorsWithoutLeakingTokens() async throws {
		let token = String(repeating: "z", count: 64)
		let (client, _) = try makeNotificationsClient { _ in
			(409, #"{"error":"CONFLICT","message":"This push device token is already registered to another user."}"#)
		}
		do {
			_ = try await client.registerPushDevice(token: token, platform: .ios)
			Issue.record("Expected registration to fail")
		} catch APIError.server(let status, let error, let message) {
			#expect(status == 409)
			#expect(error == "CONFLICT")
			#expect(message == "This push device token is already registered to another user.")
			#expect(!message.contains(token))
		}
	}

	@Test func stubClientStoresDevicesAndPreferences() async throws {
		let client = StubHareClient(signedIn: true)
		let token = String(repeating: "s", count: 64)
		let device = try await client.registerPushDevice(token: token, platform: .watchos)
		#expect(device.platform == .watchos)
		#expect(try await client.pushDevices().count == 1)

		let preferences = try await client.updateNotificationPreferences(
			NotificationPreferences(
				runCompleted: false, approvalRequired: true,
				scheduledTaskFailed: false, quietHoursEnabled: true))
		#expect(preferences.runCompleted == false)
		#expect(try await client.getNotificationPreferences().quietHoursEnabled == true)

		let removed = try await client.unregisterPushDevice(token: token)
		#expect(removed.deleted)
		#expect(try await client.pushDevices().isEmpty)
	}

	@Test func pushDevicePlatformMetadataAndShortToken() {
		let platforms: [PushDevicePlatform] = [.ios, .ipados, .macos, .watchos, .tvos]
		#expect(Set(platforms.map(\.displayName)).count == platforms.count)
		#expect(Set(platforms.map(\.systemImage)).count == platforms.count)

		let device = PushDevice(
			id: "pd_1",
			token: "abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890",
			platform: .ios,
			createdAt: "2026-12-28T00:00:00.000Z",
			updatedAt: "2026-12-28T00:00:00.000Z"
		)
		#expect(device.shortToken.count < device.token.count)
		#expect(device.shortToken.hasPrefix("abcdef"))
		#expect(device.shortToken.hasSuffix("7890"))
	}
}
