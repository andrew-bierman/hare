import Foundation

/// What `StubHareClient` answers for activity.
public enum StubActivity: String, Sendable {
	/// No run yet, as for a new org.
	case empty
	/// A busy week in the personal org, with a run in progress; the team org has none.
	case sample
	/// An older server without the endpoint.
	case unsupported
}

extension Activity {
	/// A busy week ending at `now`, for previews and UI tests.
	public static func sample(now: Date = .now) -> Activity {
		let assistant = StubHareClient.sampleAgents["org_personal"]![0]
		let notes = StubHareClient.sampleAgents["org_personal"]![1]
		let nowMs = Int(now.timeIntervalSince1970 * 1000)
		let minute = 60_000

		func run(
			_ id: String, _ agent: Agent, _ trigger: RunTrigger, _ status: RunStatus, minutesAgo: Int,
			durationMs: Int?, tokens: Int, toolCalls: Int = 0, toolFailures: Int = 0
		) -> ActivityRun {
			let start = nowMs - minutesAgo * minute
			return ActivityRun(
				id: id, agentId: agent.id, agentName: agent.name, trigger: trigger, status: status,
				model: agent.modelId ?? "", startedAt: start, endedAt: durationMs.map { start + $0 },
				durationMs: durationMs, tokens: tokens, toolCalls: toolCalls, toolFailures: toolFailures)
		}

		var calendar = Calendar(identifier: .gregorian)
		calendar.timeZone = TimeZone(identifier: "UTC") ?? .current
		let tokens = [82_000, 140_000, 61_000, 0, 188_000, 230_000, 96_000]
		let today = tokens.count - 1
		let daily = tokens.enumerated().map { index, tokens in
			let date = calendar.date(byAdding: .day, value: index - today, to: now) ?? now
			let parts = calendar.dateComponents([.year, .month, .day], from: date)
			let key = String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
			return Day(date: key, runs: tokens / 16_000, failed: tokens > 200_000 ? 2 : 0, tokens: tokens)
		}

		return Activity(
			live: [run("run_live", assistant, .chat, .running, minutesAgo: 2, durationMs: nil, tokens: 5200, toolCalls: 3)],
			recent: [
				run("run_1", assistant, .webhook, .error, minutesAgo: 9, durationMs: 4200, tokens: 3100, toolCalls: 2, toolFailures: 1),
				run("run_2", notes, .schedule, .completed, minutesAgo: 55, durationMs: 72_000, tokens: 18_400, toolCalls: 6),
				run("run_3", assistant, .chat, .aborted, minutesAgo: 180, durationMs: 9000, tokens: 2100),
			],
			totals: Totals(
				runs: 48, completed: 44, failed: 3, stopped: 1, medianDurationMs: 8400, inputTokens: 640_000,
				outputTokens: 157_000, toolCalls: 120, toolFailures: 6),
			topAgents: [
				TopAgent(agentId: assistant.id, agentName: assistant.name, runs: 36, failed: 3, tokens: 610_000, lastRunAt: nowMs - 2 * minute),
				TopAgent(agentId: notes.id, agentName: notes.name, runs: 12, failed: 0, tokens: 187_000, lastRunAt: nowMs - 55 * minute),
			],
			tools: [
				Tool(tool: "web_search", server: nil, calls: 70, failures: 0),
				Tool(tool: "create_issue", server: "linear", calls: 50, failures: 6),
			],
			triggers: [
				Trigger(
					agentId: assistant.id, agentName: assistant.name, kind: .webhook, runs: 9, failed: 1,
					lastRunAt: nowMs - 9 * minute, enabled: false, lastDelivery: .rejected),
				Trigger(
					agentId: notes.id, agentName: notes.name, kind: .schedule, runs: 7, failed: 0,
					lastRunAt: nowMs - 55 * minute),
			],
			daily: daily)
	}
}
