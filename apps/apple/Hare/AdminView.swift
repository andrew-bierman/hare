import HareKit
import HareUI
import SwiftUI

/// Native Platform Admin view matching `apps/web/src/routes/_app/admin.tsx`.
struct AdminView: View {
	private enum OrgStatusFilter: String, CaseIterable, Identifiable {
		case all = "All"
		case active = "Active"
		case suspended = "Suspended"
		var id: String { rawValue }
	}

	@Environment(AppModel.self) private var model
	@State private var orgs: [AdminOrg] = []
	@State private var reconcileRuns: [AdminReconcileRun] = []
	@State private var searchQuery = ""
	@State private var statusFilter: OrgStatusFilter = .all
	@State private var isLoading = false
	@State private var loadError: String?
	@State private var actionError: String?
	@State private var grantTarget: AdminOrg?
	@State private var capsTarget: AdminOrg?

	private var filteredOrgs: [AdminOrg] {
		let query = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
		return orgs.filter { org in
			switch statusFilter {
			case .all:
				break
			case .active:
				guard org.status == .active else { return false }
			case .suspended:
				guard org.status == .suspended else { return false }
			}
			guard !query.isEmpty else { return true }
			return org.name.localizedStandardContains(query)
				|| org.slug.localizedStandardContains(query)
				|| org.id.localizedStandardContains(query)
		}
	}

	var body: some View {
		Group {
			if isLoading && orgs.isEmpty {
				Form {
					Section("Organizations") {
						ForEach(0..<4, id: \.self) { _ in
							HareSkeletonPlaceholder {
								VStack(alignment: .leading, spacing: HareSpacing.xs) {
									Text("Organization Name")
										.font(HareTypography.body)
									Text("Balance and daily cap")
										.font(HareTypography.caption)
								}
								.padding(.vertical, HareSpacing.xs)
							}
						}
					}
				}
				.formStyle(.grouped)
				.accessibilityLabel("Loading admin data")
			} else if let loadError, orgs.isEmpty {
				ContentUnavailableView {
					Label("Couldn't Load Admin", systemImage: "shield.slash")
				} description: {
					Text(loadError)
				} actions: {
					Button("Try Again") { Task { await load() } }
				}
			} else {
				Form {
					Section("Organizations") {
						if !orgs.isEmpty {
							Picker("Status", selection: $statusFilter) {
								ForEach(OrgStatusFilter.allCases) { filter in
									Text(filter.rawValue).tag(filter)
								}
							}
							.pickerStyle(.segmented)
							.accessibilityLabel("Filter organizations by status")
						}
						if orgs.isEmpty {
							Text("No organizations yet.")
								.foregroundStyle(.secondary)
						} else if filteredOrgs.isEmpty {
							VStack(alignment: .leading, spacing: HareSpacing.sm) {
								Text("No organizations match the current filter.")
									.font(HareTypography.callout)
									.foregroundStyle(.secondary)
								Button("Clear Filters") {
									searchQuery = ""
									statusFilter = .all
								}
								.buttonStyle(.borderless)
							}
							.padding(.vertical, HareSpacing.xs)
						} else {
							ForEach(filteredOrgs) { org in
								AdminOrgRow(
									org: org,
									onGrant: { grantTarget = org },
									onCaps: { capsTarget = org },
									onToggleVoice: { enabled in Task { await toggleVoice(org, enabled: enabled) } },
									onToggleSuspended: { suspended in
										Task { await toggleSuspended(org, suspended: suspended) }
									}
								)
								.equatable()
							}
						}
					}

					if !reconcileRuns.isEmpty {
						Section("Recent Reconcile Runs") {
							ForEach(reconcileRuns.prefix(20)) { run in
								AdminReconcileRunRow(run: run)
									.equatable()
							}
						}
					}
				}
				.formStyle(.grouped)
				.searchable(text: $searchQuery, prompt: "Search organizations")
				.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
				.frame(maxWidth: .infinity)
			}
		}
		.navigationTitle("Platform Admin")
		.refreshable { await load() }
		.task { await load() }
		.hareSensoryFeedback(.selection, trigger: statusFilter)
		.sensoryFeedback(.error, trigger: actionError) { _, error in
			error != nil
		}
		.sheet(item: $grantTarget) { org in
			GrantCreditsSheet(org: org) { amountUsd in
				try await model.client.grantOrgCredits(
					orgId: org.id,
					amountUsd: amountUsd,
					ref: "grant:\(UUID().uuidString.lowercased())"
				)
				await load()
			}
		}
		.sheet(item: $capsTarget) { org in
			EditOrgCapsSheet(org: org) { dailyCapUsd, markupBps in
				_ = try await model.client.setOrgCaps(
					orgId: org.id,
					dailyCapUsd: dailyCapUsd,
					markupBps: markupBps
				)
				await load()
			}
		}
		.alert("Admin Action Failed", isPresented: Binding(
			get: { actionError != nil },
			set: { if !$0 { actionError = nil } }
		)) {
			Button("OK", role: .cancel) {}
		} message: {
			Text(actionError ?? "")
		}
	}

	private func load() async {
		isLoading = true
		loadError = nil
		defer { isLoading = false }
		do {
			async let orgsTask = model.client.adminOrgs()
			async let runsTask = model.client.adminReconcileRuns()
			let (loadedOrgs, loadedRuns) = try await (orgsTask, runsTask)
			orgs = loadedOrgs
			reconcileRuns = loadedRuns
		} catch {
			loadError = error.localizedDescription
		}
	}

	private func toggleVoice(_ org: AdminOrg, enabled: Bool) async {
		do {
			_ = try await model.client.setOrgVoice(orgId: org.id, enabled: enabled)
			await load()
		} catch {
			actionError = error.localizedDescription
		}
	}

	private func toggleSuspended(_ org: AdminOrg, suspended: Bool) async {
		do {
			_ = try await model.client.setOrgSuspended(orgId: org.id, suspended: suspended)
			await load()
		} catch {
			actionError = error.localizedDescription
		}
	}
}

private struct AdminOrgRow: View, Equatable {
	let org: AdminOrg
	let onGrant: () -> Void
	let onCaps: () -> Void
	let onToggleVoice: (Bool) -> Void
	let onToggleSuspended: (Bool) -> Void

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.org == rhs.org
	}

	var body: some View {
		VStack(alignment: .leading, spacing: HareSpacing.sm) {
			HStack {
				VStack(alignment: .leading, spacing: HareSpacing.xxs) {
					Text(org.name).font(HareTypography.headline)
					Text(org.slug).font(HareTypography.caption).foregroundStyle(.secondary)
				}
				Spacer()
				HareBadge(
					org.status == .active ? "Active" : "Suspended",
					tone: org.status == .active ? .success : .error
				)
			}
			LabeledContent("Balance", value: Price.usd(org.balanceMicroUsd))
			LabeledContent(
				"Daily Cap",
				value: org.dailyCapMicroUsd.map(Price.usd) ?? "No cap"
			)
			LabeledContent(
				"Markup",
				value: String(format: "%.2f× (%d bps)", Double(org.markupBps) / 10_000.0, org.markupBps)
			)
			Toggle("Voice Enabled", isOn: Binding(
				get: { org.voiceEnabled },
				set: { onToggleVoice($0) }
			))
			HStack {
				Button("Grant Credits", action: onGrant)
					.buttonStyle(.bordered)
					.accessibilityHint("Grants USD credits to \(org.name)")
				Button("Caps & Markup", action: onCaps)
					.buttonStyle(.bordered)
					.accessibilityHint("Edits daily cap and markup for \(org.name)")
				Spacer()
				Button(
					org.status == .active ? "Suspend" : "Reactivate",
					role: org.status == .active ? .destructive : nil
				) {
					onToggleSuspended(org.status == .active)
				}
				.buttonStyle(.bordered)
				.accessibilityHint(
					org.status == .active
						? "Suspends \(org.name)"
						: "Reactivates \(org.name)"
				)
			}
			.font(HareTypography.caption)
		}
		.padding(.vertical, HareSpacing.xs)
	}
}

private struct GrantCreditsSheet: View {
	let org: AdminOrg
	let onSubmit: (String) async throws -> Void
	@Environment(\.dismiss) private var dismiss
	@State private var amountUsd = ""
	@State private var isSubmitting = false
	@State private var errorMessage: String?

	var body: some View {
		NavigationStack {
			Form {
				Section("Organization") {
					LabeledContent("Name", value: org.name)
					LabeledContent("Current Balance", value: Price.usd(org.balanceMicroUsd))
				}
				Section("Grant Amount (USD)") {
					TextField("e.g. 10.00", text: $amountUsd)
						#if os(iOS)
							.keyboardType(.decimalPad)
						#endif
				}
				if let errorMessage {
					Section {
						HareInlineErrorView(errorMessage)
					}
				}
			}
			.navigationTitle("Grant Credits")
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					HareDismissButton("Cancel") { dismiss() }
						.disabled(isSubmitting)
				}
				ToolbarItem(placement: .confirmationAction) {
					if isSubmitting {
						ProgressView()
							.controlSize(.small)
							.accessibilityLabel("Granting Credits")
					} else {
						Button("Grant") {
							Task { await submit() }
						}
						.disabled(amountUsd.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
					}
				}
			}
			.interactiveDismissDisabled(isSubmitting)
			.sensoryFeedback(.error, trigger: errorMessage) { _, error in
				error != nil
			}
		}
	}

	private func submit() async {
		isSubmitting = true
		errorMessage = nil
		defer { isSubmitting = false }
		do {
			try await onSubmit(amountUsd.trimmingCharacters(in: .whitespacesAndNewlines))
			dismiss()
		} catch {
			errorMessage = error.localizedDescription
		}
	}
}

private struct EditOrgCapsSheet: View {
	let org: AdminOrg
	let onSubmit: (String?, Int) async throws -> Void
	@Environment(\.dismiss) private var dismiss
	@State private var dailyCapUsd: String
	@State private var markupBpsText: String
	@State private var isSubmitting = false
	@State private var errorMessage: String?

	init(org: AdminOrg, onSubmit: @escaping (String?, Int) async throws -> Void) {
		self.org = org
		self.onSubmit = onSubmit
		_dailyCapUsd = State(
			initialValue: org.dailyCapMicroUsd.map { String(format: "%.2f", Double($0) / 1_000_000.0) } ?? ""
		)
		_markupBpsText = State(initialValue: "\(org.markupBps)")
	}

	var body: some View {
		NavigationStack {
			Form {
				Section {
					TextField("Daily cap USD (blank = no cap)", text: $dailyCapUsd)
						#if os(iOS)
							.keyboardType(.decimalPad)
						#endif
					TextField("Markup (bps, e.g. 10000 = 1.00×)", text: $markupBpsText)
						#if os(iOS)
							.keyboardType(.numberPad)
						#endif
				} header: {
					Text(org.name)
				}
				if let errorMessage {
					Section {
						HareInlineErrorView(errorMessage)
					}
				}
			}
			.navigationTitle("Caps & Markup")
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					HareDismissButton("Cancel") { dismiss() }
						.disabled(isSubmitting)
				}
				ToolbarItem(placement: .confirmationAction) {
					if isSubmitting {
						ProgressView()
							.controlSize(.small)
							.accessibilityLabel("Saving Caps")
					} else {
						Button("Save") {
							Task { await submit() }
						}
					}
				}
			}
			.interactiveDismissDisabled(isSubmitting)
			.sensoryFeedback(.error, trigger: errorMessage) { _, error in
				error != nil
			}
		}
	}

	private func submit() async {
		guard let markupBps = Int(markupBpsText.trimmingCharacters(in: .whitespacesAndNewlines)),
			markupBps >= 10_000
		else {
			errorMessage = "Markup must be at least 10000 bps (1.00×)."
			return
		}
		isSubmitting = true
		errorMessage = nil
		defer { isSubmitting = false }
		let trimmedCap = dailyCapUsd.trimmingCharacters(in: .whitespacesAndNewlines)
		do {
			try await onSubmit(trimmedCap.isEmpty ? nil : trimmedCap, markupBps)
			dismiss()
		} catch {
			errorMessage = error.localizedDescription
		}
	}
}

private struct AdminReconcileRunRow: View, Equatable {
	let run: AdminReconcileRun

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.run == rhs.run
	}

	var body: some View {
		HStack {
			VStack(alignment: .leading, spacing: HareSpacing.xxs) {
				Text(run.organizationName)
					.font(HareTypography.subheadline.weight(.medium))
				HareBadge(
					run.status == .ok ? "OK" : "Drift",
					tone: run.status == .ok ? .neutral : .error
				)
			}
			Spacer()
			Text(Price.usd(run.balanceDriftMicroUsd))
				.font(HareTypography.subheadline.monospacedDigit())
				.foregroundStyle(.secondary)
		}
	}
}
