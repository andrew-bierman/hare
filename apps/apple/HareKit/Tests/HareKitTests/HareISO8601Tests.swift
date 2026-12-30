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
		#expect(HareISO8601.parseDateTime("2026-02-29T00:00:00Z") == nil)
		#expect(HareISO8601.parseDateTime("2026-04-31T00:00:00Z") == nil)
		#expect(HareISO8601.parseDateTime("2026-04-01T25:00:00Z") == nil)
		#expect(HareISO8601.parseFullDate("") == nil)
		#expect(HareISO8601.parseFullDate("invalid") == nil)
		#expect(HareISO8601.parseFullDate("2026-02-29", timeZone: .gmt) == nil)
		#expect(HareISO8601.shortDate(fromISO: "not-a-date") == "not-a-date")
		#expect(!HareISO8601.shortDate(fromISO: "2026-04-01T12:34:56Z").isEmpty)
		#expect(!HareISO8601.shortDate(fromEpochMs: 1_775_046_896_000).isEmpty)
	}

	@Test func fastPathMatchesFoundationAcrossLeapYearsNegativeOffsetsAndPreEpochDates() throws {
		let samples = [
			"1969-12-31T23:59:59Z",
			"1970-01-01T00:00:00Z",
			"2000-02-29T12:00:00Z",
			"2024-02-29T23:59:59.5Z",
			"2026-04-01T05:15:30.123456-07:00",
			"2026-12-31T23:59:59+05:30",
		]
		let fracStyle = Date.ISO8601FormatStyle(includingFractionalSeconds: true, timeZone: .gmt)
		let wholeStyle = Date.ISO8601FormatStyle(includingFractionalSeconds: false, timeZone: .gmt)
		for raw in samples {
			let expected = try (try? fracStyle.parse(raw)) ?? wholeStyle.parse(raw)
			let actual = try #require(HareISO8601.parseDateTime(raw))
			#expect(abs(actual.timeIntervalSince(expected)) < 0.000_001)
			#expect(HareISO8601.formatDateTime(actual) == wholeStyle.format(actual))
			#expect(
				HareISO8601.formatFullDate(actual, timeZone: .gmt)
					== Date.ISO8601FormatStyle(timeZone: .gmt).year().month().day().format(actual)
			)
		}
	}
}
