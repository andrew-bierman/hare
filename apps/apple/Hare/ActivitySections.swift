import Charts
import HareKit
import HareUI
import SwiftUI

/// Home's activity, busiest question first: what is running, how the week went, and what drove it. A section
/// with nothing in it is left out.
struct ActivitySections: View {
	let activity: Activity
	let knownAgentIDs: Set<Agent.ID>
	/// The split view's selection; nil inside a navigation stack.
	let selection: Binding<Agent.ID?>?

	var body: some View {
		Section("Running Now") {
			ForEach(activity.live, id: \.rowID) { run in
				AgentLink(agentID: run.agentId, knownAgentIDs: knownAgentIDs, selection: selection) {
					LiveRunRow(run: run).equatable()
				}
			}
			if activity.live.isEmpty {
				Text("Nothing is running.")
					.foregroundStyle(.secondary)
			}
		}
		if activity.totals.runs > 0 {
			Section("Last \(activity.days) Days") { TotalsRows(totals: activity.totals).equatable() }
		}
		if !activity.recent.isEmpty {
			Section("Recent Runs") {
				ForEach(activity.recent, id: \.rowID) { run in
					AgentLink(agentID: run.agentId, knownAgentIDs: knownAgentIDs, selection: selection) {
						RecentRunRow(run: run).equatable()
					}
				}
			}
		}
		if !activity.topAgents.isEmpty {
			Section("Top Agents") {
				ForEach(activity.topAgents, id: \.rowID) { agent in
					AgentLink(agentID: agent.agentId, knownAgentIDs: knownAgentIDs, selection: selection) {
						HStack(spacing: HareSpacing.md) {
							AgentPersonaView(agentID: agent.agentId, size: 28)
							VStack(alignment: .leading, spacing: HareSpacing.xxs) {
								Text(agent.agentName)
									.font(HareTypography.body)
								Text(ActivityFormat.detail(agent))
									.font(HareTypography.caption)
									.foregroundStyle(HareColors.secondaryLabel)
							}
							Spacer(minLength: HareSpacing.sm)
							Text(agent.lastRunDate, format: .relative(presentation: .named))
								.font(HareTypography.caption)
								.foregroundStyle(HareColors.secondaryLabel)
						}
						.accessibilityElement(children: .combine)
					}
				}
			}
		}
		if !activity.tools.isEmpty {
			Section("Tools & MCP") {
				ForEach(activity.tools, id: \.rowID) { ToolRow(tool: $0).equatable() }
			}
		}
		TriggersSection(triggers: activity.triggers, knownAgentIDs: knownAgentIDs, selection: selection)
		if activity.hasDailyTokens {
			Section("Tokens per Day") { TokensChart(days: activity.daily).equatable() }
		}
		if activity.totals.tokens > 0 {
			Section {
				HareAITokenUsageCard(
					title: "Token Breakdown",
					subtitle: "Last \(activity.days) days · \(ActivityFormat.count(activity.totals.runs, "run"))",
					totals: activity.totals,
					topAgents: activity.topAgents
				)
				.equatable()
				.groupBoxStyle(.row)
				.accessibilityIdentifier("homeTokenUsageCard")
			}
		}
	}
}

/// Schedules and webhooks. The server lists every endpoint, so a long list starts short.
struct TriggersSection: View {
	let triggers: [Activity.Trigger]
	let knownAgentIDs: Set<Agent.ID>
	let selection: Binding<Agent.ID?>?
	@State private var showsAll = false

	private static let short = 6

	var body: some View {
		if !triggers.isEmpty {
			Section("Triggers") {
				ForEach(showsAll ? triggers : Array(triggers.prefix(Self.short)), id: \.rowID) { trigger in
					AgentLink(agentID: trigger.agentId, knownAgentIDs: knownAgentIDs, selection: selection) {
						ActivityRow(
							title: trigger.agentName, detail: ActivityFormat.detail(trigger),
							symbol: trigger.isOff ? "pause.circle" : trigger.kind.symbol, date: trigger.lastRunDate
						)
						.equatable()
					}
				}
				if !showsAll, triggers.count > Self.short {
					Button("Show All \(triggers.count)") { showsAll = true }
						.accessibilityHint("Reveals all \(triggers.count) triggers")
				}
			}
		}
	}
}

/// Opens an agent the way its own row does: pushes its chat in a stack, selects it in the split view. There it
/// is a button, because several rows linking to one agent would otherwise all highlight as selected. A run whose
/// agent isn't listed is only text.
private struct AgentLink<Label: View>: View {
	let agentID: Agent.ID
	let knownAgentIDs: Set<Agent.ID>
	let selection: Binding<Agent.ID?>?
	@ViewBuilder let label: Label

	var body: some View {
		if !knownAgentIDs.contains(agentID) {
			label
		} else if let selection {
			Button {
				selection.wrappedValue = agentID
			} label: {
				label.contentShape(.rect)
			}
			.buttonStyle(.plain)
		} else {
			NavigationLink(value: agentID) { label }
		}
	}
}

/// A name over one line of detail, with an icon before and a relative time after.
private struct ActivityRow: View, Equatable {
	let title: String
	let detail: String
	let symbol: String
	var tint: Color = HareColors.secondaryLabel
	var date: Date?
	@ScaledMetric(relativeTo: .title3) private var symbolWidth: CGFloat = 24

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.title == rhs.title
			&& lhs.detail == rhs.detail
			&& lhs.symbol == rhs.symbol
			&& lhs.tint == rhs.tint
			&& lhs.date == rhs.date
	}

	var body: some View {
		HStack(spacing: HareSpacing.md) {
			Image(systemName: symbol)
				.font(HareTypography.title3)
				.foregroundStyle(tint)
				.frame(width: symbolWidth)
				.accessibilityHidden(true)
			VStack(alignment: .leading, spacing: HareSpacing.xxs) {
				Text(title)
					.font(HareTypography.body)
				Text(detail)
					.font(HareTypography.caption)
					.foregroundStyle(HareColors.secondaryLabel)
			}
			Spacer(minLength: HareSpacing.sm)
			if let date {
				Text(date, format: .relative(presentation: .named))
					.font(HareTypography.caption)
					.foregroundStyle(HareColors.secondaryLabel)
			}
		}
		.accessibilityElement(children: .combine)
	}
}

private struct LiveRunRow: View, Equatable {
	let run: ActivityRun

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.run == rhs.run
	}

	var body: some View {
		HStack(spacing: HareSpacing.md) {
			AgentPersonaView(
				agentID: run.agentId,
				state: run.status == .running ? .thinking : .idle,
				size: 28
			)
			VStack(alignment: .leading, spacing: HareSpacing.xxs) {
				Text(run.agentName)
					.font(HareTypography.body)
				Text(ActivityFormat.liveDetail(run))
					.font(HareTypography.caption)
					.foregroundStyle(HareColors.secondaryLabel)
			}
			Spacer(minLength: HareSpacing.sm)
			// Counts up by itself. A start ahead of this device's clock would count down instead.
			Text(min(run.startDate, .now), style: .timer)
				.font(HareTypography.caption)
				.monospacedDigit()
				.multilineTextAlignment(.trailing)
				.foregroundStyle(HareColors.secondaryLabel)
		}
		.accessibilityElement(children: .combine)
		.accessibilityIdentifier("liveRun")
	}
}

private struct RecentRunRow: View, Equatable {
	let run: ActivityRun

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.run == rhs.run
	}

	var body: some View {
		ActivityRow(
			title: run.agentName, detail: ActivityFormat.recentDetail(run), symbol: run.status.symbol,
			tint: run.status.tint, date: run.startDate)
	}
}

private struct TotalsRows: View, Equatable {
	let totals: Activity.Totals

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.totals == rhs.totals
	}

	var body: some View {
		LabeledContent("Runs", value: totals.runs.formatted())
		if let rate = totals.successRate {
			LabeledContent("Success Rate", value: ActivityFormat.percent(rate))
		}
		if let duration = totals.medianDurationMs {
			LabeledContent("Median Duration", value: ActivityFormat.duration(milliseconds: duration))
		}
		LabeledContent("Tokens", value: ActivityFormat.compact(totals.tokens))
		if let rate = totals.toolFailureRate {
			LabeledContent("Tool Failure Rate", value: ActivityFormat.percent(rate))
		}
	}
}

private struct ToolRow: View, Equatable {
	let tool: Activity.Tool

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.tool == rhs.tool
	}

	var body: some View {
		LabeledContent {
			Text(ActivityFormat.detail(tool))
				.font(HareTypography.caption.monospacedDigit())
		} label: {
			Text(tool.tool)
				.font(HareTypography.body)
			Text(tool.server ?? "Built in")
				.font(HareTypography.caption)
		}
	}
}

private struct TokensChart: View, Equatable {
	private struct Bar: Identifiable, Equatable {
		let id: String
		let date: Date
		let day: Activity.Day
	}

	private let days: [Activity.Day]
	private let bars: [Bar]
	@State private var selectedDate: Date?
	@ScaledMetric(relativeTo: .body) private var chartHeight: CGFloat = 160

	init(days: [Activity.Day]) {
		self.days = days
		self.bars = days.compactMap { day in
			ActivityFormat.day(day.date).map { Bar(id: day.date, date: $0, day: day) }
		}
	}

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.days == rhs.days
	}

	private var selectedBar: Bar? {
		guard let selectedDate else { return nil }
		return bars.first { Calendar.current.isDate($0.date, inSameDayAs: selectedDate) }
	}

	var body: some View {
		Chart {
			ForEach(bars) { bar in
				BarMark(
					x: .value("Day", bar.date, unit: .day),
					y: .value("Tokens", bar.day.tokens)
				)
				.foregroundStyle(
					selectedBar == nil || selectedBar?.id == bar.id
						? HareColors.accent
						: HareColors.accent.opacity(0.35)
				)
				.cornerRadius(4)
				.accessibilityLabel(Text(bar.date, format: .dateTime.weekday(.wide).month(.wide).day()))
				.accessibilityValue(
					Text("\(ActivityFormat.compact(bar.day.tokens)) tokens, \(ActivityFormat.count(bar.day.runs, "run"))"))
			}

			if let selectedBar {
				RuleMark(x: .value("Selected Day", selectedBar.date, unit: .day))
					.foregroundStyle(HareColors.secondaryLabel.opacity(0.35))
					.lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 3]))
					.annotation(
						position: .top,
						spacing: HareSpacing.xs,
						overflowResolution: .init(x: .fit(to: .chart), y: .disabled)
					) {
						VStack(alignment: .leading, spacing: HareSpacing.xxs) {
							Text(selectedBar.date, format: .dateTime.weekday(.abbreviated).month(.abbreviated).day())
								.font(HareTypography.caption2.weight(.semibold))
							Text(
								"\(ActivityFormat.compact(selectedBar.day.tokens)) tokens · \(ActivityFormat.count(selectedBar.day.runs, "run"))"
							)
							.font(HareTypography.caption2.monospacedDigit())
							.foregroundStyle(HareColors.secondaryLabel)
						}
						.chartCallout()
					}
			}
		}
		.chartXSelection(value: $selectedDate)
		.hareSensoryFeedback(.selection, trigger: selectedBar?.id)
		.chartXAxis {
			AxisMarks(values: .stride(by: .day)) { _ in
				AxisValueLabel(format: Date.FormatStyle().weekday(.narrow), centered: true)
			}
		}
		.chartYAxis {
			AxisMarks { _ in
				AxisGridLine()
				AxisValueLabel(format: IntegerFormatStyle<Int>().notation(.compactName))
			}
		}
		.frame(height: chartHeight)
		.padding(.vertical, HareSpacing.sm)
		.accessibilityLabel("Tokens per day")
		.accessibilityHint("Touch and drag across bars to inspect daily tokens and runs.")
		.accessibilityIdentifier("tokensChart")
	}
}

extension RunStatus {
	/// Always beside the status's own symbol and label, never the only sign of it.
	fileprivate var tint: Color {
		switch self {
		case .running: HareColors.accent
		case .completed: HareColors.success
		case .error: HareColors.error
		case .interrupted: HareColors.warning
		case .aborted, .unknown: HareColors.secondaryLabel
		}
	}
}

extension View {
	/// The value shown above a selected bar. It covers the chart's grid, so it needs a solid background.
	func chartCallout() -> some View {
		padding(.horizontal, HareSpacing.sm)
			.padding(.vertical, HareSpacing.xs)
			.background(.background.secondary, in: .rect(cornerRadius: HareRadius.sm))
			.accessibilityHidden(true)
	}
}
