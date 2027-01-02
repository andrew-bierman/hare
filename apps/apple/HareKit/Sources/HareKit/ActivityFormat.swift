import Foundation

/// How activity reads on screen: rates, durations, counts, and one-line details.
public enum ActivityFormat {
	/// `part` of `whole`, or nil when there is nothing to take a share of.
	public static func rate(_ part: Int, of whole: Int) -> Double? {
		whole > 0 ? min(max(Double(part) / Double(whole), 0), 1) : nil
	}

	/// "94.5%". A share that isn't quite none or all never rounds to "0%" or "100%".
	public static func percent(_ rate: Double, locale: Locale = .autoupdatingCurrent) -> String {
		let style = FloatingPointFormatStyle<Double>.Percent(locale: locale).precision(.fractionLength(0...1))
		if rate > 0, rate < 0.001 { return "<" + 0.001.formatted(style) }
		if rate < 1, rate > 0.999 { return ">" + 0.999.formatted(style) }
		return rate.formatted(style)
	}

	/// "850 ms", "4.2 s", "42 s", "3 min 5 s", "2 h 10 min".
	public static func duration(milliseconds: Int, locale: Locale = .autoupdatingCurrent) -> String {
		let ms = max(milliseconds, 0)
		if ms < 1000 { return "\(ms) ms" }
		if ms < 9950 {
			let style = FloatingPointFormatStyle<Double>(locale: locale).precision(.fractionLength(0...1))
			return "\((Double(ms) / 1000).formatted(style)) s"
		}
		let seconds = (ms + 500) / 1000
		if seconds < 60 { return "\(seconds) s" }
		if seconds < 3600 { return joined("\(seconds / 60) min", seconds % 60, "s") }
		return joined("\(seconds / 3600) h", seconds % 3600 / 60, "min")
	}

	private static func joined(_ first: String, _ rest: Int, _ unit: String) -> String {
		rest == 0 ? first : "\(first) \(rest) \(unit)"
	}

	/// "950", "12K", "1.2M".
	public static func compact(_ count: Int, locale: Locale = .autoupdatingCurrent) -> String {
		count.formatted(IntegerFormatStyle<Int>(locale: locale).notation(.compactName))
	}

	/// "1 run", "1,204 runs".
	public static func count(_ count: Int, _ noun: String, locale: Locale = .autoupdatingCurrent) -> String {
		"\(count.formatted(IntegerFormatStyle<Int>(locale: locale))) \(noun)\(count == 1 ? "" : "s")"
	}

	/// A live run: "Chat · 3 tool calls".
	public static func liveDetail(_ run: ActivityRun, locale: Locale = .autoupdatingCurrent) -> String {
		line([run.trigger.label, count(run.toolCalls, "tool call", locale: locale)])
	}

	/// A finished run: "Failed · Webhook · 4.2 s · 1 tool failure".
	public static func recentDetail(_ run: ActivityRun, locale: Locale = .autoupdatingCurrent) -> String {
		line([
			run.status.label, run.trigger.label,
			run.durationMs.map { duration(milliseconds: $0, locale: locale) },
			run.toolFailures > 0 ? count(run.toolFailures, "tool failure", locale: locale) : nil,
		])
	}

	/// "18 runs · 2 failed · 120K tokens".
	public static func detail(_ agent: Activity.TopAgent, locale: Locale = .autoupdatingCurrent) -> String {
		line([
			count(agent.runs, "run", locale: locale), failed(agent.failed, locale: locale),
			"\(compact(agent.tokens, locale: locale)) tokens",
		])
	}

	/// "40 calls · 2.5% failed".
	public static func detail(_ tool: Activity.Tool, locale: Locale = .autoupdatingCurrent) -> String {
		line([
			count(tool.calls, "call", locale: locale),
			tool.failureRate.map { $0 == 0 ? "No failures" : "\(percent($0, locale: locale)) failed" },
		])
	}

	/// "Webhook · Off · 4 runs · 1 failed · Last delivery rejected".
	public static func detail(_ trigger: Activity.Trigger, locale: Locale = .autoupdatingCurrent) -> String {
		line([
			trigger.kind.label, trigger.isOff ? "Off" : nil,
			trigger.runs == 0 ? "No runs" : count(trigger.runs, "run", locale: locale),
			failed(trigger.failed, locale: locale), trigger.lastDelivery?.label,
			rejection(trigger, locale: locale),
		])
	}

	/// "Last rejected Dec 25, 3:04 PM: signature did not match", or nil when no delivery was rejected.
	private static func rejection(_ trigger: Activity.Trigger, locale: Locale) -> String? {
		guard let date = trigger.lastRejectedDate, let reason = trigger.lastRejectionReason else { return nil }
		let style = Date.FormatStyle(locale: locale).month(.abbreviated).day().hour().minute()
		return "Last rejected \(date.formatted(style)): \(reason.label)"
	}

	/// The calendar day of a `YYYY-MM-DD` key, at noon so no timezone or DST change moves it to a neighbour.
	public static func day(_ key: String, calendar: Calendar = .autoupdatingCurrent) -> Date? {
		guard let (year, month, day) = parseDayKey(key) else { return nil }
		// The key is a Gregorian date, whatever calendar the member uses.
		let gregorian: Calendar
		if calendar.identifier == .gregorian {
			gregorian = calendar
		} else {
			var cal = Calendar(identifier: .gregorian)
			cal.timeZone = calendar.timeZone
			gregorian = cal
		}
		return gregorian.date(from: DateComponents(year: year, month: month, day: day, hour: 12))
	}

	private static func parseDayKey(_ key: String) -> (year: Int, month: Int, day: Int)? {
		let utf8 = key.utf8
		var idx = utf8.startIndex
		guard let year = scanUnsignedInt(utf8, &idx),
			idx < utf8.endIndex, utf8[idx] == 0x2D
		else { return nil }
		idx = utf8.index(after: idx)
		guard let month = scanUnsignedInt(utf8, &idx),
			idx < utf8.endIndex, utf8[idx] == 0x2D
		else { return nil }
		idx = utf8.index(after: idx)
		guard let day = scanUnsignedInt(utf8, &idx), idx == utf8.endIndex else { return nil }
		return (year, month, day)
	}

	private static func scanUnsignedInt(_ utf8: String.UTF8View, _ idx: inout String.Index) -> Int? {
		var value = 0
		var digits = 0
		while idx < utf8.endIndex {
			let b = utf8[idx]
			guard b >= 0x30 && b <= 0x39 else { break }
			if digits >= 9 { return nil }
			value = value * 10 + Int(b - 0x30)
			digits += 1
			idx = utf8.index(after: idx)
		}
		return digits > 0 ? value : nil
	}

	private static func failed(_ count: Int, locale: Locale) -> String? {
		count > 0 ? "\(count.formatted(IntegerFormatStyle<Int>(locale: locale))) failed" : nil
	}

	private static func line(_ parts: [String?]) -> String {
		var result = ""
		var hasAny = false
		for part in parts {
			guard let part else { continue }
			if hasAny { result.append(" · ") }
			hasAny = true
			result.append(part)
		}
		return result
	}

	/// A server's identifier as words: "batch_job" → "Batch job".
	fileprivate static func words(_ identifier: String) -> String {
		guard let first = identifier.first else { return "Unknown" }
		var out = ""
		out.reserveCapacity(identifier.utf8.count)
		out.append(first == "_" ? " " : first.uppercased())
		for ch in identifier.dropFirst() {
			out.append(ch == "_" ? " " : ch)
		}
		return out
	}
}

extension RunTrigger {
	public var label: String {
		switch self {
		case .chat: "Chat"
		case .voice: "Voice"
		case .api: "API"
		case .schedule: "Schedule"
		case .webhook: "Webhook"
		case .subAgent: "Sub-agent"
		case .unknown(let value): ActivityFormat.words(value)
		}
	}

	/// An SF Symbol name.
	public var symbol: String {
		switch self {
		case .chat: "bubble.left"
		case .voice: "waveform"
		case .api: "chevron.left.forwardslash.chevron.right"
		case .schedule: "calendar.badge.clock"
		case .webhook: "bolt.horizontal"
		case .subAgent: "arrow.triangle.branch"
		case .unknown: "questionmark.circle"
		}
	}
}

extension RunStatus {
	public var label: String {
		switch self {
		case .running: "Running"
		case .completed: "Completed"
		case .error: "Failed"
		case .aborted: "Stopped"
		case .interrupted: "Interrupted"
		case .unknown(let value): ActivityFormat.words(value)
		}
	}

	/// An SF Symbol name; each status has its own shape, so none is told by color alone.
	public var symbol: String {
		switch self {
		case .running: "play.circle"
		case .completed: "checkmark.circle"
		case .error: "xmark.octagon"
		case .aborted: "stop.circle"
		case .interrupted: "exclamationmark.triangle"
		case .unknown: "questionmark.circle"
		}
	}
}

extension WebhookRejection {
	/// Reads after "Last rejected …: ".
	public var label: String {
		switch self {
		case .missingHeaders: "missing signature headers"
		case .invalidTimestamp: "invalid timestamp"
		case .timestampOutOfWindow: "timestamp too old or too new"
		case .noV1Signature: "no v1 signature"
		case .invalidSecret: "unusable signing secret"
		case .signatureMismatch: "signature did not match"
		case .memberLeft: "its member left the organization"
		case .unknown(let value): value
		}
	}
}

extension WebhookDelivery {
	public var label: String {
		switch self {
		case .accepted: "Last delivery accepted"
		case .duplicate: "Last delivery was a duplicate"
		case .rejected: "Last delivery rejected"
		case .unknown(let value): "Last delivery: \(ActivityFormat.words(value).lowercased())"
		}
	}
}
