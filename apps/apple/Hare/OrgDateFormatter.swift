import Foundation

enum OrgDateFormatter {
	static func shortDate(fromISO value: String) -> String {
		let parser = ISO8601DateFormatter()
		parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
		if let date = parser.date(from: value) ?? ISO8601DateFormatter().date(from: value) {
			return date.formatted(date: .abbreviated, time: .shortened)
		}
		return value
	}

	static func shortDate(fromEpochMs ms: Int64) -> String {
		Date(timeIntervalSince1970: TimeInterval(ms) / 1000)
			.formatted(date: .abbreviated, time: .shortened)
	}
}
