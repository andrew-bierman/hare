import Foundation

/// Zero-allocation ISO-8601 date parsing and formatting helpers using `Sendable` `Date.ISO8601FormatStyle`.
public enum HareISO8601 {
	private static let internetDateTimeFractional = Date.ISO8601FormatStyle(
		includingFractionalSeconds: true,
		timeZone: .gmt
	)
	private static let internetDateTime = Date.ISO8601FormatStyle(
		includingFractionalSeconds: false,
		timeZone: .gmt
	)

	/// Parses an RFC 3339 / ISO-8601 internet date-time string (with or without fractional seconds).
	public static func parseDateTime(_ value: String) -> Date? {
		guard !value.isEmpty else { return nil }
		if let date = try? internetDateTimeFractional.parse(value) {
			return date
		}
		return try? internetDateTime.parse(value)
	}

	/// Formats a `Date` as a UTC ISO-8601 internet date-time string (e.g. `2026-04-01T12:34:56Z`).
	public static func formatDateTime(_ date: Date) -> String {
		internetDateTime.format(date)
	}

	/// Parses an ISO-8601 calendar full date (`YYYY-MM-DD`) in the given timezone.
	public static func parseFullDate(_ value: String, timeZone: TimeZone = .current) -> Date? {
		guard !value.isEmpty else { return nil }
		let style = Date.ISO8601FormatStyle(timeZone: timeZone).year().month().day()
		return try? style.parse(value)
	}

	/// Formats a `Date` as an ISO-8601 calendar full date (`YYYY-MM-DD`) in the given timezone.
	public static func formatFullDate(_ date: Date, timeZone: TimeZone = .current) -> String {
		Date.ISO8601FormatStyle(timeZone: timeZone).year().month().day().format(date)
	}

	/// Formats an ISO-8601 timestamp as an abbreviated date + shortened time string, falling back to `value`.
	public static func shortDate(fromISO value: String) -> String {
		guard let date = parseDateTime(value) else { return value }
		return date.formatted(date: .abbreviated, time: .shortened)
	}

	/// Formats a Unix epoch millisecond timestamp as an abbreviated date + shortened time string.
	public static func shortDate(fromEpochMs ms: Int64) -> String {
		Date(timeIntervalSince1970: TimeInterval(ms) / 1000)
			.formatted(date: .abbreviated, time: .shortened)
	}
}
