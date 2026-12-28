import Foundation

/// An APNs device token registered to the signed-in user (`/api/v1/me/push-devices`).
public struct PushDevice: Identifiable, Codable, Hashable, Sendable {
	public enum Platform: String, Codable, CaseIterable, Hashable, Sendable {
		case ios
		case macos
		case watchos

		public var displayName: String {
			switch self {
			case .ios: "iPhone"
			case .macos: "Mac"
			case .watchos: "Apple Watch"
			}
		}

		public var systemImage: String {
			switch self {
			case .ios: "iphone"
			case .macos: "laptopcomputer"
			case .watchos: "applewatch"
			}
		}
	}

	public let id: String
	public let token: String
	public let platform: Platform
	public let createdAt: String
	public let updatedAt: String

	public init(
		id: String, token: String, platform: Platform,
		createdAt: String = "", updatedAt: String = ""
	) {
		self.id = id
		self.token = token
		self.platform = platform
		self.createdAt = createdAt
		self.updatedAt = updatedAt
	}

	/// A short, non-sensitive identifier for display; the full token is never shown in UI.
	public var shortToken: String {
		guard token.count > 12 else { return token }
		return "\(token.prefix(6))…\(token.suffix(4))"
	}
}

public typealias PushDevicePlatform = PushDevice.Platform

public struct PushDevicesResponse: Codable, Hashable, Sendable {
	public let devices: [PushDevice]

	public init(devices: [PushDevice]) {
		self.devices = devices
	}
}

public typealias PushDevicesOutput = PushDevicesResponse
public typealias PushDeviceListResponse = PushDevicesResponse

public struct RegisterPushDeviceRequest: Codable, Hashable, Sendable {
	public let token: String
	public let platform: PushDevice.Platform

	public init(token: String, platform: PushDevice.Platform) {
		self.token = token
		self.platform = platform
	}
}

public typealias RegisterPushDeviceInput = RegisterPushDeviceRequest

public struct DeletePushDeviceResponse: Codable, Hashable, Sendable {
	public let deleted: Bool

	public init(deleted: Bool) {
		self.deleted = deleted
	}
}

public typealias UnregisterPushDeviceResponse = DeletePushDeviceResponse
public typealias DeletePushDeviceOutput = DeletePushDeviceResponse
