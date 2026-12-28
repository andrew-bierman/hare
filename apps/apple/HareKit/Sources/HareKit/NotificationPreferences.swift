import Foundation

/// Per-user APNs notification preferences (`/api/v1/me/notification-preferences`).
public struct NotificationPreferences: Codable, Hashable, Sendable {
	public let runCompleted: Bool
	public let approvalRequired: Bool
	public let scheduledTaskFailed: Bool
	public let quietHoursEnabled: Bool

	public init(
		runCompleted: Bool = true,
		approvalRequired: Bool = true,
		scheduledTaskFailed: Bool = true,
		quietHoursEnabled: Bool = false
	) {
		self.runCompleted = runCompleted
		self.approvalRequired = approvalRequired
		self.scheduledTaskFailed = scheduledTaskFailed
		self.quietHoursEnabled = quietHoursEnabled
	}

	/// Server defaults when the user has never saved preferences.
	public static let defaults = NotificationPreferences()

	public func setting(
		runCompleted: Bool? = nil,
		approvalRequired: Bool? = nil,
		scheduledTaskFailed: Bool? = nil,
		quietHoursEnabled: Bool? = nil
	) -> NotificationPreferences {
		NotificationPreferences(
			runCompleted: runCompleted ?? self.runCompleted,
			approvalRequired: approvalRequired ?? self.approvalRequired,
			scheduledTaskFailed: scheduledTaskFailed ?? self.scheduledTaskFailed,
			quietHoursEnabled: quietHoursEnabled ?? self.quietHoursEnabled)
	}
}

/// Partial update body accepted by `PUT /api/v1/me/notification-preferences`.
public struct NotificationPreferencesUpdate: Codable, Hashable, Sendable {
	public let runCompleted: Bool?
	public let approvalRequired: Bool?
	public let scheduledTaskFailed: Bool?
	public let quietHoursEnabled: Bool?

	public init(
		runCompleted: Bool? = nil,
		approvalRequired: Bool? = nil,
		scheduledTaskFailed: Bool? = nil,
		quietHoursEnabled: Bool? = nil
	) {
		self.runCompleted = runCompleted
		self.approvalRequired = approvalRequired
		self.scheduledTaskFailed = scheduledTaskFailed
		self.quietHoursEnabled = quietHoursEnabled
	}

	public init(_ preferences: NotificationPreferences) {
		self.runCompleted = preferences.runCompleted
		self.approvalRequired = preferences.approvalRequired
		self.scheduledTaskFailed = preferences.scheduledTaskFailed
		self.quietHoursEnabled = preferences.quietHoursEnabled
	}
}

public typealias NotificationPreferencesOutput = NotificationPreferences
public typealias UpdateNotificationPreferencesInput = NotificationPreferencesUpdate
