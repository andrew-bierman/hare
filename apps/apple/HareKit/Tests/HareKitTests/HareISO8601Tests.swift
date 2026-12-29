import Foundation
import Testing

@testable import HareKit

struct HareISO8601Tests {
	@Test func parsesInternetDateTimeWithAndWithoutFractionalSeconds() throws {
		let fractional = try #require(HareISO8601.parseDateTime("2026-04-01T12:34:56.789Z"))
		let whole = try #require(HareISO8601.parseDateTime("2026-04-01T12:34:56Z"))
		let offset = try #require(HareISO8601.parseDateTime("2026-04-01T14:34:56+02:00"))

		#expect(abs(fractional.timeIntervalSince(whole) - 0.789) < 0.001)
		#expect(offset == whole)
		#expect(HareISO8601.formatDateTime(whole) == "2026-04-01T12:34:56Z")
	}

	@Test func roundTripsFullDatesInExplicitTimezone() throws {
		let gmt = TimeZone.gmt
		let parsed = try #require(HareISO8601.parseFullDate("2026-04-01", timeZone: gmt))
		#expect(HareISO8601.formatFullDate(parsed, timeZone: gmt) == "2026-04-01")
	}

	@Test func handlesInvalidAndEmptyInputsGracefully() {
		#expect(HareISO8601.parseDateTime("") == nil)
		#expect(HareISO8601.parseDateTime("not-a-date") == nil)
		#expect(HareISO8601.parseFullDate("") == nil)
		#expect(HareISO8601.parseFullDate("invalid") == nil)
		#expect(HareISO8601.shortDate(fromISO: "not-a-date") == "not-a-date")
		#expect(!HareISO8601.shortDate(fromISO: "2026-04-01T12:34:56Z").isEmpty)
		#expect(!HareISO8601.shortDate(fromEpochMs: 1_775_046_896_000).isEmpty)
	}
}
