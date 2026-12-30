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

					if !summary.todayByAgent.isEmpty {
						Section("Today by Agent") {
							ForEach(summary.todayByAgent) { agent in
								LabeledContent(agent.agentName, value: Price.usd(agent.spendMicroUsd))
							}
						}
					}

					if let daily = model.dailySpend, !daily.days.isEmpty {
						Section("Recent Daily Spend") {
							ForEach(daily.days.suffix(7).reversed()) { day in
								LabeledContent(day.date, value: Price.usd(day.spendMicroUsd))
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
						let byokCount = ledger.items.filter { $0.credential == "byok" }.count
						if byokCount > 0 {
							ByokUsageSection(byokCount: byokCount)
						}
						LedgerSection(ledger: ledger)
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

private struct OverviewSection: View {
	let summary: UsageSummary
	let turnsToday: Int?
	let onChangeTimezone: () -> Void

	var body: some View {
		Section("Overview") {
			LabeledContent("Balance", value: Price.usd(summary.balanceMicroUsd))
				.accessibilityIdentifier("usageBalance")
			LabeledContent("Today's Spend", value: Price.usd(summary.todayOrgSpendMicroUsd))
			if let cap = summary.dailyCapMicroUsd {
				LabeledContent("Daily Cap", value: Price.usd(cap))
			} else {
				LabeledContent("Daily Cap", value: "No cap")
			}
			if let turnsToday {
				LabeledContent("Turns Today", value: "\(turnsToday)")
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
				Label(error, systemImage: "exclamationmark.triangle")
					.foregroundStyle(.red)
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

private struct ByokUsageSection: View {
	let byokCount: Int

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

private struct LedgerSection: View {
	let ledger: LedgerEntriesResponse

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
	@Environment(\.dismiss) private var dismiss
	let currentTimezone: String
	let onSelect: (String) -> Void
	@State private var search = ""

	private var filteredTimezones: [String] {
		let all = TimeZone.knownTimeZoneIdentifiers
		let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
		guard !query.isEmpty else { return all }
		return all.filter { $0.localizedCaseInsensitiveContains(query) }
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
