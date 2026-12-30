#if !os(watchOS) && !os(tvOS)
import AIElementsSwift
#endif
import HareKit
import SwiftUI
import Testing
@testable import HareUI

@Suite("HareUI daily spend cap status")
struct DailyCapStatusTests {
	@Test func returnsNilWithoutPositiveCap() {
		#expect(hareDailyCapStatus(spendMicroUsd: 500_000, capMicroUsd: nil) == nil)
		#expect(hareDailyCapStatus(spendMicroUsd: 500_000, capMicroUsd: 0) == nil)
		#expect(hareDailyCapStatus(spendMicroUsd: 500_000, capMicroUsd: -100) == nil)
	}

	@Test func classifiesSuccessWarningAndErrorThresholds() throws {
		let low = try #require(hareDailyCapStatus(spendMicroUsd: 740_000, capMicroUsd: 1_000_000))
		#expect(low.percent == 74)
		#expect(low.remainingMicroUsd == 260_000)
		#expect(!low.isOverCap)
		#expect(low.tone == .success)

		let warn = try #require(hareDailyCapStatus(spendMicroUsd: 750_000, capMicroUsd: 1_000_000))
		#expect(warn.percent == 75)
		#expect(warn.remainingMicroUsd == 250_000)
		#expect(!warn.isOverCap)
		#expect(warn.tone == .warning)

		let highWarn = try #require(hareDailyCapStatus(spendMicroUsd: 940_000, capMicroUsd: 1_000_000))
		#expect(highWarn.percent == 94)
		#expect(highWarn.tone == .warning)

		let critical = try #require(hareDailyCapStatus(spendMicroUsd: 950_000, capMicroUsd: 1_000_000))
		#expect(critical.percent == 95)
		#expect(critical.remainingMicroUsd == 50_000)
		#expect(!critical.isOverCap)
		#expect(critical.tone == .error)
	}

	@Test func clampsOverCapFractionAndNegativeSpend() throws {
		let over = try #require(hareDailyCapStatus(spendMicroUsd: 1_250_000, capMicroUsd: 1_000_000))
		#expect(over.fraction == 1.0)
		#expect(over.percent == 125)
		#expect(over.remainingMicroUsd == 0)
		#expect(over.isOverCap)
		#expect(over.tone == .error)

		let negative = try #require(hareDailyCapStatus(spendMicroUsd: -50_000, capMicroUsd: 1_000_000))
		#expect(negative.spendMicroUsd == 0)
		#expect(negative.fraction == 0)
		#expect(negative.percent == 0)
		#expect(negative.remainingMicroUsd == 1_000_000)
		#expect(!negative.isOverCap)
		#expect(negative.tone == .success)
	}
}

#if !os(watchOS) && !os(tvOS)
@Suite("HareUI AI token usage bridge")
struct AITokenUsageBridgeTests {
	@Test func mapsActivityTotalsAndLatency() {
		let totals = Activity.Totals(
			runs: 14,
			completed: 13,
			failed: 1,
			medianDurationMs: 2_450,
			inputTokens: 84_200,
			outputTokens: 15_800
		)
		let breakdown = hareTokenUsageBreakdown(from: totals, estimatedCostUSD: 0.42)
		#expect(breakdown.inputTokens == 84_200)
		#expect(breakdown.outputTokens == 15_800)
		#expect(breakdown.totalTokens == 100_000)
		#expect(breakdown.estimatedCostUSD == 0.42)

		let latency = hareLatencyTelemetry(medianDurationMs: totals.medianDurationMs)
		#expect(latency?.totalDurationSeconds == 2.45)
		#expect(hareLatencyTelemetry(medianDurationMs: nil) == nil)
		#expect(hareLatencyTelemetry(medianDurationMs: 0) == nil)
		#expect(hareLatencyTelemetry(medianDurationMs: -10) == nil)
	}

	@Test func filtersZeroTokenAgentsAndAppliesLimit() {
		let agents = [
			Activity.TopAgent(agentId: "a1", agentName: "Assistant", runs: 12, failed: 0, tokens: 45_000, lastRunAt: 1_000),
			Activity.TopAgent(agentId: "a2", agentName: "Idle", runs: 0, failed: 0, tokens: 0, lastRunAt: 1_000),
			Activity.TopAgent(agentId: "a3", agentName: "Researcher", runs: 1, failed: 0, tokens: 12_000, lastRunAt: 1_000),
			Activity.TopAgent(agentId: "a4", agentName: "Reviewer", runs: 4, failed: 1, tokens: 8_500, lastRunAt: 1_000),
		]
		let entries = hareTokenUsageEntries(from: agents, limit: 2)
		#expect(entries.count == 2)
		#expect(entries[0].id == "a1")
		#expect(entries[0].label == "Assistant")
		#expect(entries[0].modelName == "12 runs")
		#expect(entries[0].usage.totalTokens == 45_000)
		#expect(entries[1].id == "a3")
		#expect(entries[1].modelName == "1 run")
		#expect(entries[1].usage.totalTokens == 12_000)
		#expect(hareTokenUsageEntries(from: agents, limit: 0).isEmpty)
	}

	@MainActor
	@Test func tokenUsageCardEquatableAndInstantiation() {
		let totals = Activity.Totals(runs: 5, completed: 5, medianDurationMs: 1_200, inputTokens: 10_000, outputTokens: 2_500)
		let agents = [
			Activity.TopAgent(agentId: "a1", agentName: "Assistant", runs: 5, failed: 0, tokens: 12_500, lastRunAt: 1_000),
		]
		let a = HareAITokenUsageCard(title: "Last 7 Days", subtitle: "5 runs", totals: totals, topAgents: agents)
		let b = HareAITokenUsageCard(title: "Last 7 Days", subtitle: "5 runs", totals: totals, topAgents: agents)
		let c = HareAITokenUsageCard(title: "Last 7 Days", subtitle: "5 runs", totals: totals, topAgents: agents, initiallyExpanded: true)
		#expect(a == b)
		#expect(a != c)
	}
}
#endif
