import Foundation

/// Zero-allocation ISO-8601 date parsing and formatting helpers with pure UTF-8 RFC 3339 fast paths
/// and `Sendable` `Date.ISO8601FormatStyle` fallbacks.
public enum HareISO8601 {
	private static let internetDateTimeFractional = Date.ISO8601FormatStyle(
		includingFractionalSeconds: true,
		timeZone: .gmt
	)
	private static let internetDateTime = Date.ISO8601FormatStyle(
		includingFractionalSeconds: false,
		timeZone: .gmt
	)
	private static let gmtFullDate = Date.ISO8601FormatStyle(timeZone: .gmt).year().month().day()

	/// Parses an RFC 3339 / ISO-8601 internet date-time string (with or without fractional seconds).
	public static func parseDateTime(_ value: String) -> Date? {
		guard !value.isEmpty else { return nil }
		switch parseRFC3339Fast(value) {
		case .parsed(let date):
			return date
		case .invalid:
			return nil
		case .fallback:
			if let date = try? internetDateTimeFractional.parse(value) {
				return date
			}
			return try? internetDateTime.parse(value)
		}
	}

	/// Formats a `Date` as a UTC ISO-8601 internet date-time string (e.g. `2026-04-01T12:34:56Z`).
	public static func formatDateTime(_ date: Date) -> String {
		let rawSeconds = floor(date.timeIntervalSince1970)
		// Fast path covers 0000-01-01T00:00:00Z through 9999-12-31T23:59:59Z without ICU overhead.
		if rawSeconds >= -62_167_219_200, rawSeconds <= 253_402_300_799 {
			let wholeSeconds = Int64(rawSeconds)
			let (days, remSeconds) = floorDivMod(wholeSeconds, 86_400)
			let (year, month, day) = civilFromDays(days)
			let hour = Int(remSeconds / 3_600)
			let minute = Int((remSeconds % 3_600) / 60)
			let second = Int(remSeconds % 60)
			return String(unsafeUninitializedCapacity: 20) { buf in
				writeDigits4(year, to: buf, at: 0)
				buf[4] = 0x2D // '-'
				writeDigits2(month, to: buf, at: 5)
				buf[7] = 0x2D // '-'
				writeDigits2(day, to: buf, at: 8)
				buf[10] = 0x54 // 'T'
				writeDigits2(hour, to: buf, at: 11)
				buf[13] = 0x3A // ':'
				writeDigits2(minute, to: buf, at: 14)
				buf[16] = 0x3A // ':'
				writeDigits2(second, to: buf, at: 17)
				buf[19] = 0x5A // 'Z'
				return 20
			}
		}
		return internetDateTime.format(date)
	}

	/// Parses an ISO-8601 calendar full date (`YYYY-MM-DD`) in the given timezone.
	public static func parseFullDate(_ value: String, timeZone: TimeZone = .current) -> Date? {
		guard !value.isEmpty else { return nil }
		if timeZone == .gmt {
			switch parseGMTFullDateFast(value) {
			case .parsed(let date): return date
			case .invalid: return nil
			case .fallback: return try? gmtFullDate.parse(value)
			}
		}
		let style = Date.ISO8601FormatStyle(timeZone: timeZone).year().month().day()
		return try? style.parse(value)
	}

	/// Formats a `Date` as an ISO-8601 calendar full date (`YYYY-MM-DD`) in the given timezone.
	public static func formatFullDate(_ date: Date, timeZone: TimeZone = .current) -> String {
		if timeZone == .gmt {
			let rawSeconds = floor(date.timeIntervalSince1970)
			if rawSeconds >= -62_167_219_200, rawSeconds <= 253_402_300_799 {
				let (days, _) = floorDivMod(Int64(rawSeconds), 86_400)
				let (year, month, day) = civilFromDays(days)
				return String(unsafeUninitializedCapacity: 10) { buf in
					writeDigits4(year, to: buf, at: 0)
					buf[4] = 0x2D
					writeDigits2(month, to: buf, at: 5)
					buf[7] = 0x2D
					writeDigits2(day, to: buf, at: 8)
					return 10
				}
			}
			return gmtFullDate.format(date)
		}
		return Date.ISO8601FormatStyle(timeZone: timeZone).year().month().day().format(date)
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

	// MARK: - Pure UTF-8 RFC 3339 Fast Paths

	private enum FastParseResult {
		case parsed(Date)
		case invalid
		case fallback
	}

	private static func parseRFC3339Fast(_ value: String) -> FastParseResult {
		let utf8 = value.utf8
		// Minimum valid RFC 3339 date-time: "YYYY-MM-DDTHH:MM:SSZ" (20 bytes)
		guard utf8.count >= 20 else { return .fallback }
		return utf8.withContiguousStorageIfAvailable { bytes in
			parseRFC3339Bytes(bytes)
		} ?? parseRFC3339Bytes(Array(utf8))
	}

	private static func parseRFC3339Bytes<C: RandomAccessCollection>(_ bytes: C) -> FastParseResult where C.Element == UInt8, C.Index == Int {
		let count = bytes.count
		guard count >= 20,
			bytes[4] == 0x2D, bytes[7] == 0x2D, // '-'
			bytes[10] == 0x54 || bytes[10] == 0x74 || bytes[10] == 0x20, // 'T', 't', ' '
			bytes[13] == 0x3A, bytes[16] == 0x3A // ':'
		else { return .fallback }

		guard let year = parseDigits4(bytes, at: 0),
			let month = parseDigits2(bytes, at: 5),
			let day = parseDigits2(bytes, at: 8),
			let hour = parseDigits2(bytes, at: 11),
			let minute = parseDigits2(bytes, at: 14),
			let second = parseDigits2(bytes, at: 17)
		else { return .fallback }

		guard month >= 1, month <= 12,
			day >= 1, day <= daysInMonth(year: year, month: month),
			hour <= 23, minute <= 59, second <= 59
		else { return .invalid }

		var idx = 19
		var fraction: Double = 0
		if idx < count, bytes[idx] == 0x2E { // '.'
			idx += 1
			let fracStart = idx
			var scale = 0.1
			while idx < count {
				let b = bytes[idx]
				guard b >= 0x30 && b <= 0x39 else { break }
				if idx - fracStart < 9 {
					fraction += Double(b - 0x30) * scale
					scale *= 0.1
				}
				idx += 1
			}
			guard idx > fracStart else { return .invalid }
		}

		guard idx < count else { return .fallback }
		let offsetSeconds: Int64
		let tz = bytes[idx]
		if tz == 0x5A || tz == 0x7A { // 'Z' or 'z'
			guard idx + 1 == count else { return .fallback }
			offsetSeconds = 0
		} else if tz == 0x2B || tz == 0x2D { // '+' or '-'
			guard idx + 6 == count,
				bytes[idx + 3] == 0x3A,
				let tzHour = parseDigits2(bytes, at: idx + 1),
				let tzMinute = parseDigits2(bytes, at: idx + 4)
			else { return .fallback }
			guard tzHour <= 23, tzMinute <= 59 else { return .invalid }
			let mag = Int64(tzHour * 3_600 + tzMinute * 60)
			offsetSeconds = tz == 0x2B ? mag : -mag
		} else {
			return .fallback
		}

		let days = daysFromCivil(year: Int64(year), month: Int64(month), day: Int64(day))
		let wholeSeconds = days * 86_400 + Int64(hour * 3_600 + minute * 60 + second) - offsetSeconds
		return .parsed(Date(timeIntervalSince1970: Double(wholeSeconds) + fraction))
	}

	private static func parseGMTFullDateFast(_ value: String) -> FastParseResult {
		let utf8 = value.utf8
		guard utf8.count == 10 else { return .fallback }
		return utf8.withContiguousStorageIfAvailable { bytes in
			parseGMTFullDateBytes(bytes)
		} ?? parseGMTFullDateBytes(Array(utf8))
	}

	private static func parseGMTFullDateBytes<C: RandomAccessCollection>(_ bytes: C) -> FastParseResult where C.Element == UInt8, C.Index == Int {
		guard bytes.count == 10, bytes[4] == 0x2D, bytes[7] == 0x2D,
			let year = parseDigits4(bytes, at: 0),
			let month = parseDigits2(bytes, at: 5),
			let day = parseDigits2(bytes, at: 8)
		else { return .fallback }
		guard month >= 1, month <= 12,
			day >= 1, day <= daysInMonth(year: year, month: month)
		else { return .invalid }
		let days = daysFromCivil(year: Int64(year), month: Int64(month), day: Int64(day))
		return .parsed(Date(timeIntervalSince1970: Double(days * 86_400)))
	}

	@inline(__always)
	private static func parseDigits2<C: RandomAccessCollection>(_ bytes: C, at offset: Int) -> Int? where C.Element == UInt8, C.Index == Int {
		let d0 = bytes[offset] &- 0x30
		let d1 = bytes[offset + 1] &- 0x30
		guard d0 <= 9, d1 <= 9 else { return nil }
		return Int(d0) * 10 + Int(d1)
	}

	@inline(__always)
	private static func parseDigits4<C: RandomAccessCollection>(_ bytes: C, at offset: Int) -> Int? where C.Element == UInt8, C.Index == Int {
		let d0 = bytes[offset] &- 0x30
		let d1 = bytes[offset + 1] &- 0x30
		let d2 = bytes[offset + 2] &- 0x30
		let d3 = bytes[offset + 3] &- 0x30
		guard d0 <= 9, d1 <= 9, d2 <= 9, d3 <= 9 else { return nil }
		return Int(d0) * 1_000 + Int(d1) * 100 + Int(d2) * 10 + Int(d3)
	}

	@inline(__always)
	private static func writeDigits2(_ value: Int, to buf: UnsafeMutableBufferPointer<UInt8>, at offset: Int) {
		buf[offset] = UInt8(0x30 + value / 10)
		buf[offset + 1] = UInt8(0x30 + value % 10)
	}

	@inline(__always)
	private static func writeDigits4(_ value: Int, to buf: UnsafeMutableBufferPointer<UInt8>, at offset: Int) {
		buf[offset] = UInt8(0x30 + (value / 1_000) % 10)
		buf[offset + 1] = UInt8(0x30 + (value / 100) % 10)
		buf[offset + 2] = UInt8(0x30 + (value / 10) % 10)
		buf[offset + 3] = UInt8(0x30 + value % 10)
	}

	@inline(__always)
	private static func daysInMonth(year: Int, month: Int) -> Int {
		switch month {
		case 1, 3, 5, 7, 8, 10, 12: 31
		case 4, 6, 9, 11: 30
		case 2: ((year % 4 == 0 && year % 100 != 0) || year % 400 == 0) ? 29 : 28
		default: 0
		}
	}

	@inline(__always)
	private static func floorDivMod(_ a: Int64, _ b: Int64) -> (Int64, Int64) {
		var q = a / b
		var r = a % b
		if r < 0 {
			r += b
			q -= 1
		}
		return (q, r)
	}

	/// Howard Hinnant's civil-to-days algorithm (days since 1970-01-01).
	private static func daysFromCivil(year: Int64, month: Int64, day: Int64) -> Int64 {
		let y = year - (month <= 2 ? 1 : 0)
		let era = (y >= 0 ? y : y - 399) / 400
		let yoe = y - era * 400
		let doy = (153 * (month + (month > 2 ? -3 : 9)) + 2) / 5 + day - 1
		let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
		return era * 146_097 + doe - 719_468
	}

	/// Howard Hinnant's days-to-civil algorithm (from days since 1970-01-01).
	private static func civilFromDays(_ daysSinceEpoch: Int64) -> (year: Int, month: Int, day: Int) {
		let z = daysSinceEpoch + 719_468
		let era = (z >= 0 ? z : z - 146_096) / 146_097
		let doe = z - era * 146_097
		let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365
		let y = yoe + era * 400
		let doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
		let mp = (5 * doy + 2) / 153
		let d = doy - (153 * mp + 2) / 5 + 1
		let m = mp + (mp < 10 ? 3 : -9)
		return (Int(y + (m <= 2 ? 1 : 0)), Int(m), Int(d))
	}
}
