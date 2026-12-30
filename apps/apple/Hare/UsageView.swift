import Charts
import HareKit
import HareUI
import SwiftUI

/// Native organization usage, spend, daily caps, ledger, and BYOK provider keys view.
struct UsageView: View {
	@Environment(AppModel.self) private var model
	@State private var isLoading = false
	@State private var showsTimezonePicker = false
	@State private var showsAddKeySheet = false
	@State private var rotatingKey: OrgProviderKey?
	@State private var keyPendingDelete: OrgProviderKey?
	@State private var testingProvider: String?
	@State private var feedbackMessage: String?
	@State private var actionError: String?
	@State private var refreshFeedbackCount = 0

	private var canManage: Bool {
		if let summary = model.usageSummary {
			return summary.canManageTimezone
		}
		guard let role = model.selectedOrg?.role else { return false }
		return role == .owner || role == .admin
	}

	var body: some View {
		Group {
			if let summary = model.usageSummary {
				Form {
					OverviewSection(
						summary: summary,
						turnsToday: model.dailySpend?.turnsToday,
						onChangeTimezone: { showsTimezonePicker = true }
					)
					.equatable()

					if !summary.todayByAgent.isEmpty {
						Section("Today by Agent") {
							ForEach(summary.todayByAgent) { agent in
								AgentSpendRow(
									agent: agent,
									orgTotalMicroUsd: summary.todayOrgSpendMicroUsd
								)
								.equatable()
							}
						}
					}

					if let daily = model.dailySpend, !daily.days.isEmpty {
						let recentDays = Array(daily.days.suffix(7))
						Section("Recent Daily Spend") {
							if DailySpendChart.canRender(days: recentDays) {
								DailySpendChart(days: recentDays)
									.equatable()
							}
							ForEach(recentDays.reversed()) { day in
								DailySpendRow(day: day)
									.equatable()
							}
						}
					}

					ProviderKeysSection(
						keys: model.providerKeys,
						error: model.providerKeysError,
						canManage: canManage,
						testingProvider: testingProvider,
						onAdd: { showsAddKeySheet = true },
						onTest: { provider in Task { await testKey(provider) } },
						onRotate: { key in rotatingKey = key },
						onDelete: { key in keyPendingDelete = key }
					)

					if let ledger = model.ledgerEntries {
						let byokCount = ledger.items.reduce(0) { $0 + ($1.credential == "byok" ? 1 : 0) }
						if byokCount > 0 {
							ByokUsageSection(byokCount: byokCount)
								.equatable()
						}
						LedgerSection(ledger: ledger)
							.equatable()
					}
				}
				.formStyle(.grouped)
				.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
				.frame(maxWidth: .infinity)
			} else if let error = model.usageError {
				ContentUnavailableView {
					Label("Couldn't Load Usage", systemImage: "chart.bar")
				} description: {
					Text(error)
				} actions: {
					Button("Try Again") {
						Task { await load() }
					}
				}
				.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
				.frame(maxWidth: .infinity)
			} else {
				HareSkeletonPlaceholder(isLoading: true) {
					VStack(alignment: .leading, spacing: HareSpacing.md) {
						HareCard {
							VStack(alignment: .leading, spacing: HareSpacing.sm) {
								Text("Overview")
									.font(HareTypography.headline)
								Text("Balance · Today's Spend · Daily Cap")
									.font(HareTypography.caption)
							}
							.frame(maxWidth: .infinity, alignment: .leading)
						}
						HareCard {
							VStack(alignment: .leading, spacing: HareSpacing.sm) {
								Text("Provider Keys")
									.font(HareTypography.headline)
								Text("OpenAI · Anthropic")
									.font(HareTypography.caption)
							}
							.frame(maxWidth: .infinity, alignment: .leading)
						}
					}
					.padding(HareSpacing.lg)
					.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
				}
				.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
				.accessibilityLabel("Loading usage")
			}
		}
		.navigationTitle("Usage")
		.refreshable {
			await load()
			refreshFeedbackCount += 1
		}
		.modifier(
			UsageHaptics(refreshes: refreshFeedbackCount, message: feedbackMessage, error: actionError))
		.task(id: model.selectedOrgID) {
			await load()
		}
		.sheet(isPresented: $showsTimezonePicker) {
			TimezonePickerSheet(
				currentTimezone: model.usageSummary?.timezone ?? TimeZone.current.identifier,
				onSelect: { tz in
					Task { await updateTimezone(tz) }
				}
			)
		}
		.sheet(isPresented: $showsAddKeySheet) {
			ProviderKeyEditorSheet(mode: .add) { submission in
				_ = try await model.addProviderKey(
					provider: submission.provider, input: submission.input)
				feedbackMessage = "Saved key for \(submission.provider)."
			}
		}
		.sheet(item: $rotatingKey) { key in
			ProviderKeyEditorSheet(mode: .rotate(key)) { submission in
				_ = try await model.rotateProviderKey(
					provider: submission.provider, input: submission.input)
				feedbackMessage = "Rotated key for \(submission.provider)."
			}
		}
		.alert("Remove Provider Key?", isPresented: Binding(
			get: { keyPendingDelete != nil },
			set: { if !$0 { keyPendingDelete = nil } }
		), presenting: keyPendingDelete) { key in
			Button("Remove", role: .destructive) {
				keyPendingDelete = nil
				Task { await deleteKey(key.provider) }
			}
			Button("Cancel", role: .cancel) {}
		} message: { key in
			Text(byokDeleteDescription(provider: key.provider))
		}
		.alert("Provider Key", isPresented: Binding(
			get: { feedbackMessage != nil || actionError != nil },
			set: { if !$0 { feedbackMessage = nil; actionError = nil } }
		)) {
			Button("OK", role: .cancel) {}
		} message: {
			Text(actionError ?? feedbackMessage ?? "")
		}
	}

	@MainActor
	private func load() async {
		guard !isLoading else { return }
		isLoading = true
		defer { isLoading = false }
		async let usage: Void = model.loadUsage()
		async let keys: Void = model.loadProviderKeys()
		_ = await (usage, keys)
	}

	@MainActor
	private func updateTimezone(_ timezone: String) async {
		do {
			try await model.setOrgTimezone(timezone)
		} catch {
			actionError = error.localizedDescription
		}
	}

	@MainActor
	private func testKey(_ provider: String) async {
		guard testingProvider == nil else { return }
		testingProvider = provider
		defer { testingProvider = nil }
		do {
			let result = try await model.testProviderKey(provider: provider)
			let feedback = byokTestFeedback(provider: provider, result: result)
			if feedback.isSuccess {
				feedbackMessage = feedback.message
			} else {
				actionError = feedback.message
			}
		} catch {
			actionError = error.localizedDescription
		}
	}

	@MainActor
	private func deleteKey(_ provider: String) async {
		do {
			try await model.deleteProviderKey(provider: provider)
		} catch {
			actionError = error.localizedDescription
		}
	}
}

private struct OverviewSection: View, Equatable {
	let summary: UsageSummary
	let turnsToday: Int?
	let onChangeTimezone: () -> Void

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.summary == rhs.summary && lhs.turnsToday == rhs.turnsToday
	}

	var body: some View {
		Section("Overview") {
			LabeledContent("Balance", value: Price.usd(summary.balanceMicroUsd))
				.monospacedDigit()
				.accessibilityIdentifier("usageBalance")
			LabeledContent("Today's Spend", value: Price.usd(summary.todayOrgSpendMicroUsd))
				.monospacedDigit()
			if let cap = summary.dailyCapMicroUsd {
				LabeledContent("Daily Cap", value: Price.usd(cap))
					.monospacedDigit()
				if let capStatus = hareDailyCapStatus(
					spendMicroUsd: summary.todayOrgSpendMicroUsd,
					capMicroUsd: cap
				) {
					DailyCapProgressRow(status: capStatus)
						.equatable()
				}
			} else {
				LabeledContent("Daily Cap", value: "No cap")
			}
			if let turnsToday {
				LabeledContent("Turns Today", value: "\(turnsToday)")
					.monospacedDigit()
			}
			LabeledContent("Status", value: summary.status == .active ? "Active" : "Suspended")
			LabeledContent("Voice", value: summary.voiceEnabled ? "Enabled" : "Disabled by admin")
			LabeledContent("Mode", value: summary.mode == .hosted ? "Hosted" : "Self-hosted")
			if summary.canManageTimezone {
				Button(action: onChangeTimezone) {
					LabeledContent("Spend-Day Timezone", value: summary.timezone)
				}
				.accessibilityIdentifier("changeTimezoneButton")
			} else {
				LabeledContent("Spend-Day Timezone", value: summary.timezone)
			}
		}
	}
}

private struct DailyCapProgressRow: View, Equatable {
	let status: HareDailyCapStatus

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.status == rhs.status
	}

	private var detailLabel: String {
		if status.isOverCap {
			return "Daily cap reached"
		}
		return "\(Price.usd(status.remainingMicroUsd)) remaining"
	}

	var body: some View {
		VStack(alignment: .leading, spacing: HareSpacing.xs) {
			HStack(spacing: HareSpacing.sm) {
				Text(detailLabel)
					.font(HareTypography.caption)
					.foregroundStyle(status.isOverCap ? HareColors.error : HareColors.secondaryLabel)
				Spacer(minLength: HareSpacing.sm)
				HareBadge("\(status.percent)% used", tone: status.tone)
			}
			ProgressView(value: status.fraction)
				.progressViewStyle(.linear)
				.tint(status.tone.foregroundColor)
				.accessibilityHidden(true)
		}
		.padding(.vertical, HareSpacing.xxs)
		.accessibilityElement(children: .combine)
		.accessibilityLabel("Daily cap progress, \(status.percent) percent used, \(detailLabel)")
		.accessibilityIdentifier("dailyCapProgress")
	}
}

private struct AgentSpendRow: View, Equatable {
	let agent: UsageSummary.AgentSpend
	let orgTotalMicroUsd: Int

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.agent == rhs.agent && lhs.orgTotalMicroUsd == rhs.orgTotalMicroUsd
	}

	private var share: Double? {
		guard orgTotalMicroUsd > 0, agent.spendMicroUsd > 0 else { return nil }
		return min(1, max(0, Double(agent.spendMicroUsd) / Double(orgTotalMicroUsd)))
	}

	var body: some View {
		VStack(alignment: .leading, spacing: HareSpacing.xs) {
			LabeledContent {
				HStack(spacing: HareSpacing.xs) {
					if let share {
						Text(ActivityFormat.percent(share))
							.font(HareTypography.caption.monospacedDigit())
							.foregroundStyle(HareColors.secondaryLabel)
					}
					Text(Price.usd(agent.spendMicroUsd))
						.monospacedDigit()
				}
			} label: {
				Text(agent.agentName)
			}
			if let share {
				ProgressView(value: share)
					.progressViewStyle(.linear)
					.tint(HareColors.accent)
					.accessibilityHidden(true)
			}
		}
		.accessibilityElement(children: .combine)
	}
}

private struct DailySpendRow: View, Equatable {
	let day: DailySpendResponse.DaySpend

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.day == rhs.day
	}

	var body: some View {
		LabeledContent(day.date, value: Price.usd(day.spendMicroUsd))
			.monospacedDigit()
	}
}

private struct DailySpendChart: View, Equatable {
	private struct Bar: Identifiable, Equatable {
		let id: String
		let date: Date
		let day: DailySpendResponse.DaySpend

		var dollars: Double { Double(max(0, day.spendMicroUsd)) / 1_000_000.0 }
	}

	private let days: [DailySpendResponse.DaySpend]
	private let bars: [Bar]
	@State private var selectedDate: Date?
	@ScaledMetric(relativeTo: .body) private var chartHeight: CGFloat = 140

	init(days: [DailySpendResponse.DaySpend]) {
		self.days = days
		self.bars = days.compactMap { day in
			ActivityFormat.day(day.date).map { Bar(id: day.date, date: $0, day: day) }
		}
	}

	static func canRender(days: [DailySpendResponse.DaySpend]) -> Bool {
		var validDates = 0
		var hasPositiveSpend = false
		for day in days {
			if ActivityFormat.day(day.date) != nil {
				validDates += 1
				if day.spendMicroUsd > 0 { hasPositiveSpend = true }
			}
		}
		return validDates >= 2 && hasPositiveSpend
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
					y: .value("Spend", bar.dollars)
				)
				.foregroundStyle(
					selectedBar == nil || selectedBar?.id == bar.id
						? HareColors.accent
						: HareColors.accent.opacity(0.35)
				)
				.cornerRadius(4)
				.accessibilityLabel(Text(bar.date, format: .dateTime.weekday(.wide).month(.wide).day()))
				.accessibilityValue(Text(Price.usd(bar.day.spendMicroUsd)))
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
							Text(Price.usd(selectedBar.day.spendMicroUsd))
								.font(HareTypography.caption2.monospacedDigit())
								.foregroundStyle(HareColors.secondaryLabel)
						}
						.padding(.horizontal, HareSpacing.sm)
						.padding(.vertical, HareSpacing.xs)
						.hareGlassSurface(cornerRadius: HareRadius.sm)
						.accessibilityHidden(true)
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
			AxisMarks { value in
				AxisGridLine()
				if let dollars = value.as(Double.self) {
					AxisValueLabel {
						Text(Price.usd(Int((dollars * 1_000_000).rounded())))
					}
				}
			}
		}
		.frame(height: chartHeight)
		.padding(.vertical, HareSpacing.sm)
		.accessibilityLabel("Recent daily spend chart")
		.accessibilityHint("Touch and drag across bars to inspect daily spend.")
		.accessibilityIdentifier("dailySpendChart")
	}
}

/// A modifier of its own: these inline made `UsageView.body` too slow to type-check.
private struct UsageHaptics: ViewModifier {
	let refreshes: Int
	let message: String?
	let error: String?

	func body(content: Content) -> some View {
		content
			.hareSensoryFeedback(.impact, trigger: refreshes)
			.sensoryFeedback(trigger: message) { _, new in new == nil ? nil : .success }
			.sensoryFeedback(trigger: error) { _, new in new == nil ? nil : .error }
	}
}

private struct ProviderKeysSection: View {
	let keys: [OrgProviderKey]
	let error: String?
	let canManage: Bool
	let testingProvider: String?
	let onAdd: () -> Void
	let onTest: (String) -> Void
	let onRotate: (OrgProviderKey) -> Void
	let onDelete: (OrgProviderKey) -> Void

	var body: some View {
		Section {
			if let error {
				HareInlineErrorView(error)
			} else if keys.isEmpty {
				Text("No provider keys configured.")
					.foregroundStyle(.secondary)
			} else {
				ForEach(keys) { key in
					ProviderKeyRow(
						key: key,
						canManage: canManage,
						isTesting: testingProvider == key.provider,
						onTest: { onTest(key.provider) },
						onRotate: { onRotate(key) },
						onDelete: { onDelete(key) }
					)
					.equatable()
				}
			}
			if canManage {
				Button("Add Provider Key", systemImage: "key.fill", action: onAdd)
					.accessibilityIdentifier("addProviderKeyButton")
			}
		} header: {
			Text("Provider Keys (BYOK)")
		} footer: {
			Text("Add as many provider keys and gateways of your own as you need. A gateway (Cloudflare AI Gateway or your own URL) decides where requests go; a custom model is any model ID you then type in an agent's settings. Hare does not bill model usage that runs on them: your provider does. Keys are encrypted and never shown again. If a saved key stops working, requests fail instead of using your credits.")
		}
	}
}

private func byokDeleteDescription(provider: String) -> String {
	"Agents stop using this key. \(provider) models with a Hare price are billed to your credits instead. Agents using a custom model that relies on this key stop working until you change their model or add a new key. The stored key cannot be recovered."
}

private struct ProviderKeyRow: View, Equatable {
	let key: OrgProviderKey
	let canManage: Bool
	let isTesting: Bool
	let onTest: () -> Void
	let onRotate: () -> Void
	let onDelete: () -> Void

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.key == rhs.key
			&& lhs.canManage == rhs.canManage
			&& lhs.isTesting == rhs.isTesting
	}

	var body: some View {
		HStack {
			VStack(alignment: .leading, spacing: HareSpacing.xxs) {
				HStack(spacing: HareSpacing.xs) {
					Text(key.provider)
						.fontWeight(.medium)
					Text("•••• \(key.last4)")
						.font(HareTypography.caption.monospaced())
						.foregroundStyle(.secondary)
				}
				if let gatewayId = key.gatewayId, !gatewayId.isEmpty {
					Text("gateway: \(gatewayId)")
						.font(HareTypography.caption.monospaced())
						.foregroundStyle(.secondary)
				}
				if let baseUrl = key.baseUrl, !baseUrl.isEmpty {
					if let gateway = ByokCatalog.parseCloudflareGatewayUrl(baseUrl) {
						Text("Cloudflare AI Gateway: \(gateway.gatewayId)")
							.font(HareTypography.caption)
							.foregroundStyle(.secondary)
						if !gateway.unified {
							let path = baseUrl.split(separator: "/").dropFirst(6).joined(separator: "/")
							Text("One provider only (\(path)). To use them all, add the gateway again as a Cloudflare AI Gateway.")
								.font(HareTypography.caption)
								.foregroundStyle(.secondary)
						}
					} else {
						Text(baseUrl)
							.font(HareTypography.caption)
							.foregroundStyle(.secondary)
							.lineLimit(1)
					}
				}
			}
			Spacer()
			if isTesting {
				ProgressView()
			} else {
				HareBadge(
					key.status == .active ? "Active" : "Revoked",
					tone: key.status == .active ? .success : .error
				)
			}
			if canManage {
				Menu {
					Button("Test Connection", systemImage: "checkmark.shield", action: onTest)
					Button("Rotate Key", systemImage: "arrow.triangle.2.circlepath", action: onRotate)
					Divider()
					Button("Remove Key", systemImage: "trash", role: .destructive, action: onDelete)
				} label: {
					Image(systemName: "ellipsis.circle")
				}
				.menuStyle(.borderlessButton)
				.fixedSize()
				.accessibilityLabel("Actions for \(key.provider)")
			}
		}
		.accessibilityIdentifier("providerKeyRow-\(key.provider)")
	}
}

private struct ByokUsageSection: View, Equatable {
	let byokCount: Int

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.byokCount == rhs.byokCount
	}

	var body: some View {
		Section {
			LabeledContent("Usage on Your Own Keys", value: "\(byokCount)")
				.monospacedDigit()
				.accessibilityIdentifier("byokUsageCount")
		} header: {
			Text("BYOK Usage")
		} footer: {
			Text("Model steps that ran on your own provider keys or gateways. Hare does not bill these: your provider does.")
		}
	}
}

private struct LedgerSection: View, Equatable {
	let ledger: LedgerEntriesResponse

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.ledger == rhs.ledger
	}

	var body: some View {
		Section("Ledger") {
			if ledger.items.isEmpty {
				Text("No ledger entries yet.")
					.foregroundStyle(.secondary)
			} else {
				ForEach(ledger.items) { entry in
					LedgerEntryRow(entry: entry)
						.equatable()
				}
			}
		}
	}
}

private struct LedgerEntryRow: View, Equatable {
	let entry: LedgerEntry

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.entry == rhs.entry
	}

	private var title: String {
		switch entry.kind {
		case .grant: "Credit Grant"
		case .adjust: "Adjustment"
		case .charge: entry.agentName ?? entry.meter ?? "Charge"
		}
	}

	private var subtitle: String {
		var parts: [String] = []
		if let model = entry.model { parts.append(model) }
		if let credential = entry.credential { parts.append(credential == "byok" ? "BYOK" : "Credits") }
		parts.append(HareISO8601.shortDate(fromEpochMs: entry.at))
		return parts.joined(separator: " · ")
	}

	var body: some View {
		LabeledContent {
			Text(Price.signedUsd(entry.microUsd))
				.foregroundStyle(entry.microUsd >= 0 ? Color.green : Color.primary)
				.monospacedDigit()
		} label: {
			VStack(alignment: .leading, spacing: 2) {
				Text(title)
				Text(subtitle)
					.font(.caption)
					.foregroundStyle(.secondary)
					.lineLimit(1)
			}
		}
	}
}

private struct TimezonePickerSheet: View {
	private static let allTimezones = TimeZone.knownTimeZoneIdentifiers
	@Environment(\.dismiss) private var dismiss
	let currentTimezone: String
	let onSelect: (String) -> Void
	@State private var search = ""

	private var filteredTimezones: [String] {
		let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
		guard !query.isEmpty else { return Self.allTimezones }
		return Self.allTimezones.filter { $0.localizedCaseInsensitiveContains(query) }
	}

	var body: some View {
		NavigationStack {
			List(filteredTimezones, id: \.self) { tz in
				Button {
					onSelect(tz)
					dismiss()
				} label: {
					HStack {
						Text(tz)
							.foregroundStyle(.primary)
						Spacer()
						if tz == currentTimezone {
							Image(systemName: "checkmark")
								.foregroundStyle(.tint)
						}
					}
				}
			}
			.searchable(text: $search, prompt: "Search timezones")
			.navigationTitle("Spend-Day Timezone")
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					HareDismissButton { dismiss() }
				}
			}
			// Lone dismissal button in a searchable sheet: horizontal chrome costs less space than a vertical rail.
			.duoDisablesVerticalToolbar()
		}
	}
}
