#if !os(watchOS) && !os(tvOS)
import AIElementsSwift
#endif
import HareKit
import SwiftUI

/// Daily spend cap utilization and semantic warning threshold for an organization.
public struct HareDailyCapStatus: Equatable, Sendable {
	public let spendMicroUsd: Int
	public let capMicroUsd: Int
	/// Clamped `0...1` utilization fraction for progress bars.
	public let fraction: Double
	/// Unclamped utilization ratio (`>= 0`), allowing over-cap percentages above 100%.
	public let rawFraction: Double
	/// Rounded whole-number percentage consumed (e.g. `75`, `100`, `115`).
	public let percent: Int
	/// Remaining spend allowance in micro-USD (`0` when at or above the cap).
	public let remainingMicroUsd: Int
	public let isOverCap: Bool
	public let tone: HareBadgeTone

	public init(
		spendMicroUsd: Int,
		capMicroUsd: Int,
		fraction: Double,
		rawFraction: Double,
		percent: Int,
		remainingMicroUsd: Int,
		isOverCap: Bool,
		tone: HareBadgeTone
	) {
		self.spendMicroUsd = spendMicroUsd
		self.capMicroUsd = capMicroUsd
		self.fraction = fraction
		self.rawFraction = rawFraction
		self.percent = percent
		self.remainingMicroUsd = remainingMicroUsd
		self.isOverCap = isOverCap
		self.tone = tone
	}
}

/// Computes daily spend cap utilization and semantic warning tone (`>= 75%` warning, `>= 95%` error).
/// Returns `nil` when no positive cap is configured.
public func hareDailyCapStatus(spendMicroUsd: Int, capMicroUsd: Int?) -> HareDailyCapStatus? {
	guard let cap = capMicroUsd, cap > 0 else { return nil }
	let safeSpend = max(0, spendMicroUsd)
	let rawFraction = Double(safeSpend) / Double(cap)
	let fraction = min(1, max(0, rawFraction))
	let percent = Int((rawFraction * 100).rounded())
	let remaining = max(0, cap - safeSpend)
	let isOverCap = safeSpend >= cap
	let tone: HareBadgeTone
	if rawFraction >= 0.95 {
		tone = .error
	} else if rawFraction >= 0.75 {
		tone = .warning
	} else {
		tone = .success
	}
	return HareDailyCapStatus(
		spendMicroUsd: safeSpend,
		capMicroUsd: cap,
		fraction: fraction,
		rawFraction: rawFraction,
		percent: percent,
		remainingMicroUsd: remaining,
		isOverCap: isOverCap,
		tone: tone
	)
}

#if !os(watchOS) && !os(tvOS)
/// Maps `Activity.Totals` onto `AIElementsSwift.AITokenUsageBreakdown` using real input/output counts.
public func hareTokenUsageBreakdown(
	from totals: Activity.Totals,
	estimatedCostUSD: Double? = nil
) -> AITokenUsageBreakdown {
	AITokenUsageBreakdown(
		inputTokens: totals.inputTokens,
		outputTokens: totals.outputTokens,
		estimatedCostUSD: estimatedCostUSD
	)
}

/// Maps median run duration in milliseconds onto `AIElementsSwift.AILatencyTelemetry`.
public func hareLatencyTelemetry(medianDurationMs: Int?) -> AILatencyTelemetry? {
	guard let medianDurationMs, medianDurationMs > 0 else { return nil }
	return AILatencyTelemetry(totalDurationSeconds: Double(medianDurationMs) / 1_000.0)
}

/// Maps top-agent activity rows onto expandable `AITokenUsageEntry` rows for `AITokenUsageCard`.
public func hareTokenUsageEntries(
	from topAgents: [Activity.TopAgent],
	limit: Int = 5
) -> [AITokenUsageEntry] {
	guard limit > 0 else { return [] }
	var entries: [AITokenUsageEntry] = []
	entries.reserveCapacity(min(limit, topAgents.count))
	for agent in topAgents where agent.tokens > 0 {
		entries.append(
			AITokenUsageEntry(
				id: agent.agentId,
				label: agent.agentName,
				modelName: ActivityFormat.count(agent.runs, "run"),
				usage: AITokenUsageBreakdown(inputTokens: agent.tokens, outputTokens: 0)
			)
		)
		if entries.count >= limit { break }
	}
	return entries
}

/// Bridges `HareKit.Activity.Totals` and top-agent token counts onto `AIElementsSwift.AITokenUsageCard`
/// with Liquid Glass styling, stacked Input/Output bars, copyable telemetry, and `Equatable` diffing.
public struct HareAITokenUsageCard: View, Equatable {
	private let title: String
	private let subtitle: String?
	private let totals: Activity.Totals
	private let topAgents: [Activity.TopAgent]
	private let estimatedCostUSD: Double?
	private let initiallyExpanded: Bool

	public init(
		title: String = "Token Breakdown",
		subtitle: String? = nil,
		totals: Activity.Totals,
		topAgents: [Activity.TopAgent] = [],
		estimatedCostUSD: Double? = nil,
		initiallyExpanded: Bool = false
	) {
		self.title = title
		self.subtitle = subtitle
		self.totals = totals
		self.topAgents = topAgents
		self.estimatedCostUSD = estimatedCostUSD
		self.initiallyExpanded = initiallyExpanded
	}

	nonisolated public static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.title == rhs.title
			&& lhs.subtitle == rhs.subtitle
			&& lhs.totals == rhs.totals
			&& lhs.topAgents == rhs.topAgents
			&& lhs.estimatedCostUSD == rhs.estimatedCostUSD
			&& lhs.initiallyExpanded == rhs.initiallyExpanded
	}

	public var body: some View {
		AITokenUsageCard(
			title: title,
			modelName: subtitle,
			breakdown: hareTokenUsageBreakdown(from: totals, estimatedCostUSD: estimatedCostUSD),
			latency: hareLatencyTelemetry(medianDurationMs: totals.medianDurationMs),
			entries: hareTokenUsageEntries(from: topAgents),
			initiallyExpanded: initiallyExpanded
		)
		.hareAIElementsTheme()
	}
}
#endif
