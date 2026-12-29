import Charts
import HareKit
import HareUI
import SwiftUI

/// Home's activity, busiest question first: what is running, how the week went, and what drove it. A section
/// with nothing in it is left out.
struct ActivitySections: View {
	let activity: Activity
	/// The split view's selection; nil inside a navigation stack.
	let selection: Binding<Agent.ID?>?

	var body: some View {
		Section("Running Now") {
			ForEach(activity.live, id: \.rowID) { run in
				AgentLink(agentID: run.agentId, selection: selection) { LiveRunRow(run: run) }
			}
			if activity.live.isEmpty {
				Text("Nothing is running.")
					.foregroundStyle(.secondary)
			}
		}
		if activity.totals.runs > 0 {
			Section("Last \(activity.days) Days") { TotalsRows(totals: activity.totals) }
		}
		if !activity.recent.isEmpty {
			Section("Recent Runs") {
				ForEach(activity.recent, id: \.rowID) { run in
					AgentLink(agentID: run.agentId, selection: selection) { RecentRunRow(run: run) }
				}
			}
		}
		if !activity.topAgents.isEmpty {
			Section("Top Agents") {
				ForEach(activity.topAgents, id: \.rowID) { agent in
					AgentLink(agentID: agent.agentId, selection: selection) {
						ActivityRow(
							title: agent.agentName, detail: ActivityFormat.detail(agent), symbol: "person.crop.circle",
							date: agent.lastRunDate)
					}
				}
			}
		}
		if !activity.tools.isEmpty {
			Section("Tools & MCP") {
				ForEach(activity.tools, id: \.rowID) { ToolRow(tool: $0) }
			}
		}
		TriggersSection(triggers: activity.triggers, selection: selection)
		if activity.hasDailyTokens {
			Section("Tokens per Day") { TokensChart(days: activity.daily) }
		}
	}
}

/// Schedules and webhooks. The server lists every endpoint, so a long list starts short.
struct TriggersSection: View {
	let triggers: [Activity.Trigger]
	let selection: Binding<Agent.ID?>?
	@State private var showsAll = false

	private static let short = 6

	var body: some View {
		if !triggers.isEmpty {
			Section("Triggers") {
				ForEach(showsAll ? triggers : Array(triggers.prefix(Self.short)), id: \.rowID) { trigger in
					AgentLink(agentID: trigger.agentId, selection: selection) {
						ActivityRow(
							title: trigger.agentName, detail: ActivityFormat.detail(trigger),
							symbol: trigger.isOff ? "pause.circle" : trigger.kind.symbol, date: trigger.lastRunDate)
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
	let selection: Binding<Agent.ID?>?
	@ViewBuilder let label: Label
	@Environment(AppModel.self) private var model

	var body: some View {
		if !model.agents.contains(where: { $0.id == agentID }) {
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
private struct ActivityRow: View {
	let title: String
	let detail: String
	let symbol: String
	var tint: Color = HareColors.secondaryLabel
	var date: Date?
	@ScaledMetric(relativeTo: .title3) private var symbolWidth: CGFloat = 24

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

private struct LiveRunRow: View {
	let run: ActivityRun
	@ScaledMetric(relativeTo: .title3) private var symbolWidth: CGFloat = 24

	var body: some View {
		HStack(spacing: HareSpacing.md) {
			Image(systemName: run.status.symbol)
				.font(HareTypography.title3)
				.foregroundStyle(run.status.tint)
				.frame(width: symbolWidth)
				.accessibilityHidden(true)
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

private struct RecentRunRow: View {
	let run: ActivityRun

	var body: some View {
		ActivityRow(
			title: run.agentName, detail: ActivityFormat.recentDetail(run), symbol: run.status.symbol,
			tint: run.status.tint, date: run.startDate)
	}
}

private struct TotalsRows: View {
	let totals: Activity.Totals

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

private struct ToolRow: View {
	let tool: Activity.Tool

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

private struct TokensChart: View {
	private struct Bar: Identifiable {
		let id: String
		let date: Date
		let day: Activity.Day
	}

	private let bars: [Bar]
	@ScaledMetric(relativeTo: .body) private var chartHeight: CGFloat = 160

	init(days: [Activity.Day]) {
		bars = days.compactMap { day in
			ActivityFormat.day(day.date).map { Bar(id: day.date, date: $0, day: day) }
		}
	}

	var body: some View {
		Chart(bars) { bar in
			BarMark(
				x: .value("Day", bar.date, unit: .day),
				y: .value("Tokens", bar.day.tokens)
			)
			.accessibilityLabel(Text(bar.date, format: .dateTime.weekday(.wide).month(.wide).day()))
			.accessibilityValue(
				Text("\(ActivityFormat.compact(bar.day.tokens)) tokens, \(ActivityFormat.count(bar.day.runs, "run"))"))
		}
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
