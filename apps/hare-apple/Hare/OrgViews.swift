import HareKit
import SwiftUI

/// Native organization members & invitations view backed by `/api/v1/orgs/:orgId/members` and `/invites`.
struct MembersView: View {
	@Environment(AppModel.self) private var model
	@State private var isLoading = false
	@State private var isCreatingInvite = false
	@State private var revokingInviteID: String?
	@State private var actionError: String?
	@State private var copiedInviteID: String?

	private var canManage: Bool {
		guard let role = model.membersData?.role ?? model.selectedOrg?.role else { return false }
		return role == .owner || role == .admin
	}

	var body: some View {
		Group {
			if let data = model.membersData {
				Form {
					Section("Members") {
						ForEach(data.members) { member in
							MemberRow(member: member)
						}
					}

					if canManage || !data.invitations.isEmpty {
						Section {
							if data.invitations.isEmpty {
								Text("No pending invite links.")
									.foregroundStyle(.secondary)
							} else {
								ForEach(data.invitations) { invite in
									InviteRow(
										invite: invite,
										inviteURL: model.inviteURL(for: invite.id),
										canManage: canManage,
										isRevoking: revokingInviteID == invite.id,
										isCopied: copiedInviteID == invite.id,
										onCopy: { copyInvite(invite.id) },
										onRevoke: { Task { await revokeInvite(invite.id) } }
									)
								}
							}
						} header: {
							Text("Pending Invites")
						} footer: {
							if canManage {
								Text("Invite links expire after 48 hours and grant the Member role.")
							}
						}
					}

					if canManage {
						Section {
							Link("Manage Roles & Removals on Web", destination: model.webURL.appending(path: "members"))
								.accessibilityIdentifier("manageMembersOnWebLink")
						} footer: {
							Text("Changing member roles or removing members is available on the web.")
						}
					}
				}
				.formStyle(.grouped)
				.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
				.frame(maxWidth: .infinity)
			} else if let error = model.membersError {
				ContentUnavailableView {
					Label("Couldn't Load Members", systemImage: "person.3")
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
				ProgressView("Loading members…")
					.frame(maxWidth: .infinity, maxHeight: .infinity)
			}
		}
		.navigationTitle("Members")
		.toolbar {
			if canManage {
				PinnedTrailingToolbarItem {
					Button {
						Task { await createInvite() }
					} label: {
						if isCreatingInvite {
							ProgressView()
								.accessibilityLabel("Creating Invite Link")
						} else {
							Label("Create Invite Link", systemImage: "link.badge.plus")
						}
					}
					.disabled(isCreatingInvite)
					.accessibilityIdentifier("createInviteButton")
				}
			}
		}
		.refreshable {
			await load()
		}
		.task(id: model.selectedOrgID) {
			await load()
		}
		.alert("Members", isPresented: Binding(
			get: { actionError != nil },
			set: { if !$0 { actionError = nil } }
		)) {
			Button("OK", role: .cancel) {}
		} message: {
			Text(actionError ?? "")
		}
	}

	@MainActor
	private func load() async {
		guard !isLoading else { return }
		isLoading = true
		defer { isLoading = false }
		await model.loadMembers()
	}

	@MainActor
	private func createInvite() async {
		guard !isCreatingInvite else { return }
		isCreatingInvite = true
		defer { isCreatingInvite = false }
		do {
			let created = try await model.createInviteLink()
			copyInvite(created.id)
		} catch {
			actionError = error.localizedDescription
		}
	}

	@MainActor
	private func revokeInvite(_ id: String) async {
		guard revokingInviteID == nil else { return }
		revokingInviteID = id
		defer { revokingInviteID = nil }
		do {
			try await model.revokeInvite(id: id)
		} catch {
			actionError = error.localizedDescription
		}
	}

	private func copyInvite(_ id: String) {
		let urlString = model.inviteURL(for: id).absoluteString
		copyToPasteboard(urlString)
		copiedInviteID = id
	}
}

private struct MemberRow: View {
	let member: OrgMember

	var body: some View {
		LabeledContent {
			Text(member.role.rawValue.capitalized)
				.foregroundStyle(member.role == .member ? .secondary : .primary)
		} label: {
			VStack(alignment: .leading, spacing: 2) {
				Text(member.name)
				Text(member.email)
					.font(.caption)
					.foregroundStyle(.secondary)
			}
		}
		.accessibilityIdentifier("memberRow-\(member.id)")
	}
}

private struct InviteRow: View {
	let invite: OrgInvitation
	let inviteURL: URL
	let canManage: Bool
	let isRevoking: Bool
	let isCopied: Bool
	let onCopy: () -> Void
	let onRevoke: () -> Void

	var body: some View {
		HStack {
			VStack(alignment: .leading, spacing: 2) {
				Text("Invite link (\(invite.role.rawValue.capitalized))")
				Text("Expires \(OrgDateFormatter.shortDate(fromISO: invite.expiresAt))")
					.font(.caption)
					.foregroundStyle(.secondary)
			}
			Spacer()
			Button(isCopied ? "Copied" : "Copy", action: onCopy)
				.buttonStyle(.borderless)
			ShareLink(item: inviteURL) {
				Image(systemName: "square.and.arrow.up")
			}
			.buttonStyle(.borderless)
			if canManage {
				Button("Revoke", role: .destructive, action: onRevoke)
					.buttonStyle(.borderless)
					.disabled(isRevoking)
			}
		}
		.accessibilityIdentifier("inviteRow-\(invite.id)")
	}
}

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
				ProgressView("Loading usage…")
					.frame(maxWidth: .infinity, maxHeight: .infinity)
			}
		}
		.navigationTitle("Usage")
		.refreshable {
			await load()
		}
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
			ProviderKeyEditorSheet(mode: .add) { provider, input in
				_ = try await model.addProviderKey(provider: provider, input: input)
				feedbackMessage = "Saved key for \(provider)."
			}
		}
		.sheet(item: $rotatingKey) { key in
			ProviderKeyEditorSheet(mode: .rotate(key)) { provider, input in
				_ = try await model.rotateProviderKey(provider: provider, input: input)
				feedbackMessage = "Rotated key for \(provider)."
			}
		}
		.alert("Remove Provider Key?", isPresented: Binding(
			get: { keyPendingDelete != nil },
			set: { if !$0 { keyPendingDelete = nil } }
		), presenting: keyPendingDelete) { key in
			Button("Remove", role: .destructive) {
				Task { await deleteKey(key.provider) }
			}
			Button("Cancel", role: .cancel) {}
		} message: { key in
			Text("Agents stop using this \(key.provider) key. Models with a Hare price will bill your credits instead.")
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
			if result.ok {
				feedbackMessage = "Key for \(provider) works."
			} else {
				let detail = result.detail.map { " \($0)" } ?? ""
				actionError = "Key for \(provider) failed (\(result.reason ?? "invalid")).\(detail)"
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
				}
			}
			if canManage {
				Button("Add Provider Key", systemImage: "key.fill", action: onAdd)
					.accessibilityIdentifier("addProviderKeyButton")
			}
		} header: {
			Text("Provider Keys (BYOK)")
		} footer: {
			Text("Keys are encrypted at rest and never shown again. Usage on your own keys is billed by your provider.")
		}
	}
}

private struct ProviderKeyRow: View {
	let key: OrgProviderKey
	let canManage: Bool
	let isTesting: Bool
	let onTest: () -> Void
	let onRotate: () -> Void
	let onDelete: () -> Void

	var body: some View {
		HStack {
			VStack(alignment: .leading, spacing: 2) {
				HStack(spacing: 6) {
					Text(key.provider)
						.fontWeight(.medium)
					Text("•••• \(key.last4)")
						.font(.caption.monospaced())
						.foregroundStyle(.secondary)
				}
				if let gatewayId = key.gatewayId, !gatewayId.isEmpty {
					Text("Cloudflare AI Gateway: \(gatewayId)")
						.font(.caption)
						.foregroundStyle(.secondary)
				} else if let baseUrl = key.baseUrl, !baseUrl.isEmpty {
					Text(baseUrl)
						.font(.caption)
						.foregroundStyle(.secondary)
						.lineLimit(1)
				}
			}
			Spacer()
			if isTesting {
				ProgressView()
			} else {
				Text(key.status == .active ? "Active" : "Revoked")
					.font(.caption)
					.foregroundStyle(key.status == .active ? Color.secondary : Color.red)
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
				}
			}
		}
	}
}

private struct LedgerEntryRow: View {
	let entry: LedgerEntry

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
		parts.append(OrgDateFormatter.shortDate(fromEpochMs: entry.at))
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

private struct ProviderKeyEditorSheet: View {
	enum Mode {
		case add
		case rotate(OrgProviderKey)
	}

	@Environment(\.dismiss) private var dismiss
	@Environment(AppModel.self) private var model

	let mode: Mode
	let onSave: (String, OrgProviderKeyInput) async throws -> Void

	@State private var provider: String
	@State private var apiKey = ""
	@State private var baseUrl: String
	@State private var gatewayId: String
	@State private var gatewayToken = ""
	@State private var isChecking = false
	@State private var isSaving = false
	@State private var checkFeedback: String?
	@State private var errorMessage: String?

	private static let presets = ["openai", "anthropic", "google", "minimax", "cfgateway"]

	init(mode: Mode, onSave: @escaping (String, OrgProviderKeyInput) async throws -> Void) {
		self.mode = mode
		self.onSave = onSave
		switch mode {
		case .add:
			_provider = State(initialValue: "openai")
			_baseUrl = State(initialValue: "")
			_gatewayId = State(initialValue: "")
		case .rotate(let key):
			_provider = State(initialValue: key.provider)
			_baseUrl = State(initialValue: key.baseUrl ?? "")
			_gatewayId = State(initialValue: key.gatewayId ?? "")
		}
	}

	private var isRotating: Bool {
		if case .rotate = mode { return true }
		return false
	}

	private var currentInput: OrgProviderKeyInput {
		OrgProviderKeyInput(
			apiKey: apiKey,
			gatewayToken: gatewayToken,
			gatewayId: gatewayId,
			baseUrl: baseUrl
		)
	}

	private var canSubmit: Bool {
		!provider.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
			&& (currentInput.apiKey != nil || currentInput.gatewayToken != nil)
			&& !isSaving
			&& !isChecking
	}

	var body: some View {
		NavigationStack {
			Form {
				Section("Provider") {
					if isRotating {
						LabeledContent("Provider", value: provider)
					} else {
						Picker("Preset", selection: $provider) {
							ForEach(Self.presets, id: \.self) { name in
								Text(name).tag(name)
							}
						}
						TextField("Provider Name", text: $provider)
							#if os(iOS)
							.textInputAutocapitalization(.never)
							#endif
							.autocorrectionDisabled()
					}
					SecureField("API Key", text: $apiKey)
						.autocorrectionDisabled()
				}

				Section {
					TextField("Base URL (optional)", text: $baseUrl)
						#if os(iOS)
						.textInputAutocapitalization(.never)
						.keyboardType(.URL)
						#endif
						.autocorrectionDisabled()
					TextField("Gateway ID (optional)", text: $gatewayId)
						#if os(iOS)
						.textInputAutocapitalization(.never)
						#endif
						.autocorrectionDisabled()
					SecureField("Gateway Token (optional)", text: $gatewayToken)
						.autocorrectionDisabled()
				} header: {
					Text("Cloudflare AI Gateway / Custom Endpoint")
				} footer: {
					Text("For a Cloudflare AI Gateway, enter its gateway.ai.cloudflare.com base URL and optional cf-aig-authorization token.")
				}

				if let checkFeedback {
					Section {
						Label(checkFeedback, systemImage: "checkmark.circle")
							.foregroundStyle(.green)
					}
				}

				if let errorMessage {
					Section {
						Label(errorMessage, systemImage: "exclamationmark.triangle")
							.foregroundStyle(.red)
					}
				}

				Section {
					Button {
						Task { await checkConnection() }
					} label: {
						if isChecking {
							ProgressView()
						} else {
							Text("Test Connection")
						}
					}
					.disabled(!canSubmit)
				}
			}
			.formStyle(.grouped)
			.navigationTitle(isRotating ? "Rotate Key" : "Add Provider Key")
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					Button("Cancel", systemImage: "xmark") { dismiss() }
				}
				ToolbarItem(placement: .confirmationAction) {
					Button(isSaving ? "Saving…" : "Save", systemImage: "checkmark") {
						Task { await save() }
					}
					.disabled(!canSubmit)
				}
			}
		}
	}

	@MainActor
	private func checkConnection() async {
		isChecking = true
		checkFeedback = nil
		errorMessage = nil
		defer { isChecking = false }
		let input = currentInput
		let name = provider.trimmingCharacters(in: .whitespacesAndNewlines)
		do {
			let result = try await model.checkProviderConnection(provider: name, input: input)
			if result.ok {
				checkFeedback = "\(name) connected (not saved yet)."
			} else {
				let detail = result.detail.map { " \($0)" } ?? ""
				errorMessage = input.redact("Connection failed (\(result.reason ?? "invalid")).\(detail)")
			}
		} catch {
			errorMessage = input.redact(error.localizedDescription)
		}
	}

	@MainActor
	private func save() async {
		isSaving = true
		errorMessage = nil
		defer { isSaving = false }
		let input = currentInput
		let name = provider.trimmingCharacters(in: .whitespacesAndNewlines)
		do {
			try await onSave(name, input)
			dismiss()
		} catch {
			errorMessage = input.redact(error.localizedDescription)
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
					Button("Cancel", systemImage: "xmark") { dismiss() }
				}
			}
			// Lone dismissal button in a searchable sheet: horizontal chrome costs less space than a vertical rail.
			.duoDisablesVerticalToolbar()
		}
	}
}

private enum OrgDateFormatter {
	static func shortDate(fromISO value: String) -> String {
		let parser = ISO8601DateFormatter()
		parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
		if let date = parser.date(from: value) ?? ISO8601DateFormatter().date(from: value) {
			return date.formatted(date: .abbreviated, time: .shortened)
		}
		return value
	}

	static func shortDate(fromEpochMs ms: Int64) -> String {
		Date(timeIntervalSince1970: TimeInterval(ms) / 1000)
			.formatted(date: .abbreviated, time: .shortened)
	}
}

private func copyToPasteboard(_ text: String) {
	#if os(iOS)
	UIPasteboard.general.string = text
	#elseif os(macOS)
	NSPasteboard.general.clearContents()
	NSPasteboard.general.setString(text, forType: .string)
	#endif
}

/// The signed-in user, the org switcher, the org's pages and sign-out. The Mac shows it in Settings.
struct AccountView: View {
	/// iPhone: link to Members and Usage, which the iPad and Mac sidebar lists itself.
	var showsOrgPages = false
	@Environment(AppModel.self) private var model
	@State private var showsDeleteConfirmation = false
	@State private var isDeletingAccount = false
	@State private var deleteError: String?

	var body: some View {
		Form {
			if model.isDemoMode {
				Section {
					Label {
						Text("Demo Mode")
					} icon: {
						Image(systemName: "sparkles")
							.foregroundStyle(.tint)
					}
					.accessibilityIdentifier("demoModeBadge")
				} footer: {
					Text("You are exploring Hare with sample organizations, agents, and conversations.")
				}
			}
			if let user = model.user {
				Section {
					LabeledContent("Name", value: user.name)
					LabeledContent("Email", value: user.email)
				}
			}
			Section("Organization") {
				OrgPicker()
					.accessibilityIdentifier("orgPicker")
				if let org = model.selectedOrg {
					LabeledContent("Your Role", value: org.role.rawValue.capitalized)
				}
				if showsOrgPages {
					ForEach([AppSection.members, .usage], id: \.self) { page in
						NavigationLink(value: page) {
							Label(page.title, systemImage: page.systemImage)
						}
					}
				}
			}
			if model.isDemoMode {
				Section {
					Button("Exit Demo", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
						model.exitDemoMode()
					}
					.accessibilityIdentifier("exitDemoButton")
				}
			} else {
				Section {
					Button("Sign Out", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
						Task { await model.signOut() }
					}
					.disabled(isDeletingAccount)
					.accessibilityIdentifier("signOutButton")
				}
				Section {
					Button(role: .destructive) {
						deleteError = nil
						showsDeleteConfirmation = true
					} label: {
						Label(isDeletingAccount ? "Deleting…" : "Delete Account", systemImage: "trash")
					}
					.disabled(isDeletingAccount)
					.accessibilityIdentifier("deleteAccountButton")
					if let deleteError {
						Label(deleteError, systemImage: "exclamationmark.triangle")
							.foregroundStyle(.red)
							.accessibilityIdentifier("deleteAccountError")
					}
				} footer: {
					Text("Deleting your account is permanent. Your personal organizations and their data are removed; shared organizations stay with their other members.")
				}
			}
		}
		.formStyle(.grouped)
		.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
		.frame(maxWidth: .infinity)
		.navigationTitle("Account")
		.alert("Delete Account?", isPresented: $showsDeleteConfirmation) {
			Button("Delete Account", role: .destructive) {
				Task { await deleteAccount() }
			}
			Button("Cancel", role: .cancel) {}
		} message: {
			Text("This permanently deletes your account and cannot be undone. Organizations you own personally, with their data, will be deleted; shared organizations remain available to their other members.")
		}
	}

	@MainActor
	private func deleteAccount() async {
		guard !isDeletingAccount else { return }
		isDeletingAccount = true
		deleteError = nil
		defer { isDeletingAccount = false }
		do {
			try await model.deleteAccount()
		} catch {
			deleteError = error.localizedDescription
		}
	}
}
