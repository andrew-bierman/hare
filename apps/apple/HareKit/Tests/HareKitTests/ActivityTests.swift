import Foundation
import Testing

@testable import HareKit

private let us = Locale(identifier: "en_US")

struct ActivityDecodingTests {
	@Test func valuesFromANewerServerDecodeAsUnknown() throws {
		let json = """
			{"timeZone":"UTC","days":7,"live":[],"recent":[{"id":"r1","agentId":"a1","agentName":"Assistant",
			"trigger":"email_reply","status":"timed_out","model":"m","startedAt":1766620800000,"endedAt":null,
			"durationMs":null,"tokens":10,"toolCalls":0,"toolFailures":0,"region":"weur"}],
			"totals":{"runs":1,"completed":0,"failed":1,"stopped":0,"medianDurationMs":null,"inputTokens":6,
			"outputTokens":4,"toolCalls":0,"toolFailures":0},"topAgents":[],"tools":[],
			"triggers":[{"agentId":"a1","agentName":"Assistant","kind":"mailbox","runs":0,"failed":0,"lastRunAt":null,
			"enabled":null,"lastDelivery":"queued"}],"daily":[]}
			"""
		let activity = try JSONDecoder().decode(Activity.self, from: Data(json.utf8))
		let run = try #require(activity.recent.first)
		#expect(run.trigger == .unknown("email_reply"))
		#expect(run.trigger.label == "Email reply")
		#expect(run.status == .unknown("timed_out"))
		#expect(run.status.label == "Timed out")
		#expect(run.startDate == Date(timeIntervalSince1970: 1_766_620_800))
		#expect(activity.triggers.first?.kind == .unknown("mailbox"))
		#expect(activity.triggers.first?.lastDelivery == .unknown("queued"))
		#expect(activity.totals.tokens == 10)
	}

	@Test func hasRunsIsFalseOnlyWithoutAnyRun() {
		#expect(!Activity().hasRuns)
		#expect(!Activity(daily: [.init(date: "2026-12-25", runs: 0, failed: 0, tokens: 0)]).hasRuns)
		#expect(Activity(totals: .init(runs: 1, completed: 1)).hasRuns)
		let run = ActivityRun(
			id: "r", agentId: "a", agentName: "n", trigger: .chat, status: .running, model: "m", startedAt: 0)
		#expect(Activity(live: [run]).hasRuns)
		#expect(Activity(recent: [run]).hasRuns)
	}

	@Test func theSampleHasADistinctRowForEverything() {
		let sample = Activity.sample()
		let ids = sample.live.map(\.rowID) + sample.recent.map(\.rowID) + sample.topAgents.map(\.rowID)
			+ sample.tools.map(\.rowID) + sample.triggers.map(\.rowID)
		#expect(Set(ids).count == ids.count)
		#expect(sample.daily.count == sample.days)
		#expect(sample.hasDailyTokens)
	}

	@Test func rowIDsDistinguishCategoriesSharingSameIdentifier() {
		let run = ActivityRun(
			id: "same", agentId: "same", agentName: "n", trigger: .chat, status: .completed, model: "m", startedAt: 0
		).rowID
		let agent = Activity.TopAgent(
			agentId: "same", agentName: "n", runs: 1, failed: 0, tokens: 0, lastRunAt: 0
		).rowID
		let tool = Activity.Tool(tool: "same", server: nil, calls: 1, failures: 0).rowID
		let serverTool = Activity.Tool(tool: "same", server: "mcp", calls: 1, failures: 0).rowID
		let trigger = Activity.Trigger(
			agentId: "same", agentName: "n", kind: .chat, runs: 1, failed: 0, lastRunAt: 0
		).rowID
		let webhookTrigger = Activity.Trigger(
			agentId: "same", agentName: "n", kind: .webhook, runs: 1, failed: 0, lastRunAt: 0
		).rowID
		#expect(Set([run, agent, tool, serverTool, trigger, webhookTrigger]).count == 6)
	}
}

struct ActivityFormatTests {
	@Test func successRateLeavesOutStoppedRuns() {
		#expect(Activity.Totals(runs: 10, completed: 6, failed: 2, stopped: 2).successRate == 0.75)
		#expect(Activity.Totals(runs: 2, stopped: 2).successRate == nil)
		#expect(Activity.Totals().successRate == nil)
	}

	@Test func toolFailureRateNeedsCalls() {
		#expect(Activity.Totals(toolCalls: 40, toolFailures: 1).toolFailureRate == 0.025)
		#expect(Activity.Totals().toolFailureRate == nil)
		#expect(Activity.Tool(tool: "t", server: nil, calls: 0, failures: 0).failureRate == nil)
	}

	@Test func percentNeverRoundsToAllOrNothing() {
		#expect(ActivityFormat.percent(0, locale: us) == "0%")
		#expect(ActivityFormat.percent(1, locale: us) == "100%")
		#expect(ActivityFormat.percent(0.945, locale: us) == "94.5%")
		#expect(ActivityFormat.percent(0.9999, locale: us) == ">99.9%")
		#expect(ActivityFormat.percent(0.0001, locale: us) == "<0.1%")
	}

	@Test(arguments: [
		(-5, "0 ms"), (850, "850 ms"), (1000, "1 s"), (4200, "4.2 s"), (9949, "9.9 s"), (9950, "10 s"), (42_000, "42 s"),
		(59_600, "1 min"), (72_000, "1 min 12 s"), (3_600_000, "1 h"), (7_800_000, "2 h 10 min"),
	])
	func durations(milliseconds: Int, text: String) {
		#expect(ActivityFormat.duration(milliseconds: milliseconds, locale: us) == text)
	}

	@Test func countsAreCompactAndPluralized() {
		#expect(ActivityFormat.compact(950, locale: us) == "950")
		#expect(ActivityFormat.compact(1_200_000, locale: us) == "1.2M")
		#expect(ActivityFormat.count(1, "run", locale: us) == "1 run")
		#expect(ActivityFormat.count(1204, "run", locale: us) == "1,204 runs")
	}

	@Test func detailsSayTheOutcomeInWords() {
		let failed = ActivityRun(
			id: "r", agentId: "a", agentName: "n", trigger: .webhook, status: .error, model: "m", startedAt: 0,
			endedAt: 4200, durationMs: 4200, toolCalls: 2, toolFailures: 1)
		#expect(ActivityFormat.recentDetail(failed, locale: us) == "Failed · Webhook · 4.2 s · 1 tool failure")
		let live = ActivityRun(
			id: "r", agentId: "a", agentName: "n", trigger: .subAgent, status: .running, model: "m", startedAt: 0,
			toolCalls: 3)
		#expect(ActivityFormat.liveDetail(live, locale: us) == "Sub-agent · 3 tool calls")
		let agent = Activity.TopAgent(agentId: "a", agentName: "n", runs: 18, failed: 2, tokens: 120_000, lastRunAt: 0)
		#expect(ActivityFormat.detail(agent, locale: us) == "18 runs · 2 failed · 120K tokens")
		let tool = Activity.Tool(tool: "t", server: "s", calls: 40, failures: 1)
		#expect(ActivityFormat.detail(tool, locale: us) == "40 calls · 2.5% failed")
	}

	@Test func aTriggerSaysWhenItIsOffAndHowItsLastDeliveryWent() {
		let off = Activity.Trigger(
			agentId: "a", agentName: "n", kind: .webhook, runs: 0, failed: 0, lastRunAt: nil, enabled: false,
			lastDelivery: .rejected)
		#expect(off.isOff)
		#expect(off.lastRunDate == nil)
		#expect(ActivityFormat.detail(off, locale: us) == "Webhook · Off · No runs · Last delivery rejected")
		// A schedule has no on or off to report.
		let schedule = Activity.Trigger(agentId: "a", agentName: "n", kind: .schedule, runs: 7, failed: 0, lastRunAt: 1)
		#expect(!schedule.isOff)
		#expect(ActivityFormat.detail(schedule, locale: us) == "Schedule · 7 runs")
	}

	@Test func symbolsTellStatusesApartWithoutColor() {
		let statuses: [RunStatus] = [.running, .completed, .error, .aborted, .interrupted, .unknown("x")]
		#expect(Set(statuses.map(\.symbol)).count == statuses.count)
		#expect(Set(statuses.map(\.label)).count == statuses.count)
	}

	@Test(arguments: ["Pacific/Kiritimati", "UTC", "America/Los_Angeles"])
	func aDayStaysTheSameDayInEveryTimeZone(zone: String) throws {
		var calendar = Calendar(identifier: .gregorian)
		calendar.timeZone = try #require(TimeZone(identifier: zone))
		let date = try #require(ActivityFormat.day("2026-12-25", calendar: calendar))
		#expect(calendar.dateComponents([.year, .month, .day], from: date) == DateComponents(year: 2026, month: 12, day: 25))
		#expect(ActivityFormat.day("soon", calendar: calendar) == nil)
		#expect(ActivityFormat.day("2026--25", calendar: calendar) == nil)
		#expect(ActivityFormat.day("2026-12-25-01", calendar: calendar) == nil)
		#expect(ActivityFormat.day("", calendar: calendar) == nil)
	}

	@Test func zeroCountsAndCompactBoundariesFormatCleanly() {
		#expect(ActivityFormat.compact(0, locale: us) == "0")
		#expect(ActivityFormat.compact(1_000, locale: us) == "1K")
		#expect(ActivityFormat.count(0, "run", locale: us) == "0 runs")
	}
}
