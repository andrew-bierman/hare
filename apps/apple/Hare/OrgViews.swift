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

	private enum Kind: String, CaseIterable {
		case cloudflare
		case provider

		var title: String {
			switch self {
			case .cloudflare: "Cloudflare AI Gateway"
			case .provider: "Provider or Custom Gateway"
			}
		}
	}

	private struct GatewayPreset: Identifiable {
		let label: String
		let provider: String
		let baseUrl: String

		var id: String { provider }
	}

	private static let vendors = ["google", "minimax", "anthropic", "openai"]
	private static let gatewayPresets = [
		GatewayPreset(label: "OpenRouter", provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1"),
		GatewayPreset(label: "LiteLLM", provider: "litellm", baseUrl: "https://<your-litellm-host>/v1"),
	]

	@Environment(\.dismiss) private var dismiss
	@Environment(AppModel.self) private var model

	let mode: Mode
	let onSave: (String, OrgProviderKeyInput) async throws -> Void

	@State private var kind: Kind
	@State private var provider: String
	@State private var apiKey = ""
	@State private var accountId: String
	@State private var cloudflareGatewayId: String
	@State private var gatewayToken = ""
	@State private var gatewayId: String
	@State private var baseUrl: String
	@State private var attempted = false
	@State private var isChecking = false
	@State private var isSaving = false
	@State private var checkFeedback: String?
	@State private var errorMessage: String?

	init(mode: Mode, onSave: @escaping (String, OrgProviderKeyInput) async throws -> Void) {
		self.mode = mode
		self.onSave = onSave
		switch mode {
		case .add:
			_kind = State(initialValue: .provider)
			_provider = State(initialValue: "openai")
			_accountId = State(initialValue: "")
			_cloudflareGatewayId = State(initialValue: "")
			_gatewayId = State(initialValue: "")
			_baseUrl = State(initialValue: "")
		case .rotate(let key):
			let gateway = Self.unifiedCloudflareGateway(in: key.baseUrl)
			_kind = State(initialValue: gateway == nil ? .provider : .cloudflare)
			_provider = State(initialValue: key.provider)
			_accountId = State(initialValue: gateway?.accountId ?? "")
			_cloudflareGatewayId = State(initialValue: gateway?.gatewayId ?? "")
			_gatewayId = State(initialValue: key.gatewayId ?? "")
			_baseUrl = State(initialValue: key.baseUrl ?? "")
		}
	}

	private var isRotating: Bool {
		if case .rotate = mode { return true }
		return false
	}

	private var existingProviders: [String] {
		model.providerKeys.map(\.provider).filter { name in
			if case .rotate(let key) = mode { return name != key.provider }
			return true
		}
	}

	private var trimmedProvider: String {
		provider.trimmingCharacters(in: .whitespacesAndNewlines)
	}

	private var trimmedAccountId: String {
		accountId.trimmingCharacters(in: .whitespacesAndNewlines)
	}

	private var trimmedCloudflareGatewayId: String {
		cloudflareGatewayId.trimmingCharacters(in: .whitespacesAndNewlines)
	}

	private var cloudflareBaseUrl: String {
		"https://gateway.ai.cloudflare.com/v1/\(trimmedAccountId)/\(trimmedCloudflareGatewayId)/compat"
	}

	private var currentInput: OrgProviderKeyInput {
		switch kind {
		case .cloudflare:
			OrgProviderKeyInput(
				apiKey: apiKey,
				gatewayToken: gatewayToken,
				gatewayId: nil,
				baseUrl: cloudflareBaseUrl
			)
		case .provider:
			OrgProviderKeyInput(
				apiKey: apiKey,
				gatewayToken: nil,
				gatewayId: gatewayId,
				baseUrl: baseUrl
			)
		}
	}

	// MARK: Validation (mirrors apps/web/src/components/byok-key-form.tsx)

	private var providerProblem: String? {
		let name = trimmedProvider
		if name.isEmpty { return "Enter a provider name." }
		if name.count > 64 { return "Provider name must be 64 characters or fewer." }
		let lowercased = name.range(of: "^[a-z0-9][a-z0-9_.-]*$", options: .regularExpression) != nil
		if !lowercased {
			return "Use lowercase letters, digits, dots, dashes or underscores: model IDs start with this name."
		}
		if name == "dynamic" { return "\"dynamic\" is reserved. Choose another name." }
		if name.hasPrefix("custom-") {
			let rest = String(name.dropFirst("custom-".count))
			let fallback = rest.isEmpty ? "name" : rest
			return "Save it as \"\(fallback)\": the custom- prefix belongs to the model ID."
		}
		if !isRotating, existingProviders.contains(name) {
			let suggestion = Self.freeProviderName(name, existing: existingProviders)
			return "A key named \(name) is already saved. Rotate it, or use another name (e.g. \(suggestion)) to add another."
		}
		return nil
	}

	private var apiKeyProblem: String? {
		let value = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
		if kind == .provider, value.isEmpty { return "Enter the provider key." }
		if value.contains("\r") || value.contains("\n") { return "The key must be a single line." }
		return nil
	}

	private var accountIdProblem: String? {
		guard kind == .cloudflare else { return nil }
		if trimmedAccountId.isEmpty { return "Enter your Cloudflare account ID." }
		let hex = trimmedAccountId.range(of: "^[a-fA-F0-9]{32}$", options: .regularExpression) != nil
		return hex ? nil : "An account ID is 32 letters and digits (0-9, a-f)."
	}

	private var cloudflareGatewayIdProblem: String? {
		guard kind == .cloudflare else { return nil }
		let value = trimmedCloudflareGatewayId
		if value.isEmpty { return "Enter your gateway ID." }
		let valid = value.range(of: "^[A-Za-z0-9_-]{1,64}$", options: .regularExpression) != nil
		return valid ? nil : "A gateway ID is up to 64 letters, digits, dashes or underscores."
	}

	private var gatewayTokenProblem: String? {
		guard kind == .cloudflare else { return nil }
		let token = gatewayToken.trimmingCharacters(in: .whitespacesAndNewlines)
		if token.isEmpty, apiKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
			return "Enter a gateway token, a provider key, or both."
		}
		return lineProblem(gatewayToken, name: "token")
	}

	private var gatewayIdProblem: String? {
		guard kind == .provider else { return nil }
		let value = gatewayId.trimmingCharacters(in: .whitespacesAndNewlines)
		return value.count > 64 ? "Gateway ID must be 64 characters or fewer." : nil
	}

	private var baseUrlProblem: String? {
		guard kind == .provider else { return nil }
		let value = baseUrl.trimmingCharacters(in: .whitespacesAndNewlines)
		if value.isEmpty {
			if !Self.vendors.contains(trimmedProvider),
				gatewayId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
			{
				return "A provider of your own needs a base URL: the endpoint of your gateway."
			}
			return nil
		}
		if value.contains("<") || value.contains(">") {
			return "Replace the <placeholders> in the URL with your own values."
		}
		guard let url = URL(string: value), let scheme = url.scheme?.lowercased(),
			scheme == "http" || scheme == "https", url.host != nil
		else {
			return "Enter a valid URL (e.g. https://api.minimax.io/v1)."
		}
		return nil
	}

	private var firstProblem: String? {
		[providerProblem, apiKeyProblem, accountIdProblem, cloudflareGatewayIdProblem, gatewayTokenProblem,
			gatewayIdProblem, baseUrlProblem].compactMap(\.self).first
	}

	private var isBusy: Bool { isSaving || isChecking }

	private func lineProblem(_ value: String, name: String) -> String? {
		let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
		return trimmed.contains("\r") || trimmed.contains("\n") ? "The \(name) must be a single line." : nil
	}

	private func shownProblem(_ problem: String?, fieldValue: String) -> String? {
		guard let problem else { return nil }
		return attempted || !fieldValue.isEmpty ? problem : nil
	}

	private var kindSelection: Binding<Kind> {
		Binding(
			get: { kind },
			set: { newKind in
				guard newKind != kind else { return }
				kind = newKind
				attempted = false
				checkFeedback = nil
				errorMessage = nil
				if newKind == .cloudflare {
					provider = Self.freeProviderName("cfgateway", existing: existingProviders)
					if cloudflareGatewayId.isEmpty { cloudflareGatewayId = "default" }
				} else {
					if provider.isEmpty || provider.hasPrefix("cfgateway") { provider = "openai" }
				}
			}
		)
	}

	var body: some View {
		NavigationStack {
			Form {
				if isRotating {
					Section {
						Text("Enter a new key for \(trimmedProvider) and choose Rotate to replace the current one.")
							.font(.callout)
							.foregroundStyle(.secondary)
					}
				} else {
					Section {
						Picker("Connection Type", selection: kindSelection) {
							ForEach(Kind.allCases, id: \.self) { option in
								Text(option.title).tag(option)
							}
						}
						.pickerStyle(.segmented)
						.accessibilityIdentifier("byokKindPicker")
					} footer: {
						Text("This adds a connection: where requests go and whose key pays. Pick or type models for an agent in its settings.")
					}
				}

				cloudflareSection
				providerSection

				if let checkFeedback {
					Section {
						Label(checkFeedback, systemImage: "checkmark.circle")
							.foregroundStyle(.green)
							.accessibilityIdentifier("byokCheckFeedback")
					}
				}

				if let errorMessage {
					Section {
						Label(errorMessage, systemImage: "exclamationmark.triangle")
							.foregroundStyle(.red)
							.accessibilityIdentifier("byokError")
					}
				}

				Section {
					Button {
						Task { await checkConnection() }
					} label: {
						if isChecking {
							ProgressView()
								.accessibilityLabel("Testing Connection")
						} else {
							Text("Test Connection")
						}
					}
					.disabled(isBusy)
					.accessibilityIdentifier("byokTestConnectionButton")
				}
			}
			.formStyle(.grouped)
			.navigationTitle(isRotating ? "Rotate Key" : "Add Provider Key")
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					Button("Cancel", systemImage: "xmark") { dismiss() }
				}
				ToolbarItem(placement: .confirmationAction) {
					Button(isRotating ? "Rotate" : "Save", systemImage: "checkmark") {
						Task { await save() }
					}
					.disabled(isBusy)
					.accessibilityIdentifier("byokSaveButton")
				}
			}
		}
	}

	@ViewBuilder
	private var cloudflareSection: some View {
		if kind == .cloudflare {
			Section {
				TextField("Account ID", text: $accountId)
					#if os(iOS)
						.textInputAutocapitalization(.never)
					#endif
					.autocorrectionDisabled()
					.accessibilityIdentifier("byokAccountIDField")
				if let problem = shownProblem(accountIdProblem, fieldValue: trimmedAccountId) {
					FieldProblem(problem: problem)
				}
				TextField("Gateway ID", text: $cloudflareGatewayId)
					#if os(iOS)
						.textInputAutocapitalization(.never)
					#endif
					.autocorrectionDisabled()
					.accessibilityIdentifier("byokCloudflareGatewayIDField")
				if let problem = shownProblem(cloudflareGatewayIdProblem, fieldValue: trimmedCloudflareGatewayId) {
					FieldProblem(problem: problem)
				}
				SecureField("Gateway Token", text: $gatewayToken)
					.autocorrectionDisabled()
					.accessibilityIdentifier("byokCloudflareGatewayTokenField")
				if let problem = shownProblem(gatewayTokenProblem, fieldValue: gatewayToken) {
					FieldProblem(problem: problem)
				}
				SecureField("Provider Key (optional)", text: $apiKey)
					.autocorrectionDisabled()
					.accessibilityIdentifier("byokAPIKeyField")
				if let problem = shownProblem(apiKeyProblem, fieldValue: apiKey) {
					FieldProblem(problem: problem)
				}
				providerNameField
				if let problem = shownProblem(providerProblem, fieldValue: trimmedProvider) {
					FieldProblem(problem: problem)
				}
			} header: {
				Text("Cloudflare AI Gateway")
			} footer: {
				Text("Routes to every provider your gateway supports: OpenAI, Anthropic, Google, Workers AI and more. Hare builds the URL for you. Any model your gateway can run is a custom model you can type in an agent's settings.")
			}
		}
	}

	@ViewBuilder
	private var providerSection: some View {
		if kind == .provider {
			Section {
				TextField("Provider", text: $provider)
					#if os(iOS)
						.textInputAutocapitalization(.never)
					#endif
					.autocorrectionDisabled()
					.disabled(isRotating)
					.accessibilityIdentifier("byokProviderField")
				vendorButtons
				if let problem = shownProblem(providerProblem, fieldValue: trimmedProvider) {
					FieldProblem(problem: problem)
				}
				SecureField("Provider Key", text: $apiKey)
					.autocorrectionDisabled()
					.accessibilityIdentifier("byokAPIKeyField")
				if let problem = shownProblem(apiKeyProblem, fieldValue: apiKey) {
					FieldProblem(problem: problem)
				}
			} header: {
				Text("Provider")
			} footer: {
				Text("Pick a vendor, or name your own gateway. Agents use its models as <provider>/<model>.")
			}

			Section {
				TextField("Custom Gateway URL (optional)", text: $baseUrl)
					#if os(iOS)
						.textInputAutocapitalization(.never)
						.keyboardType(.URL)
					#endif
					.autocorrectionDisabled()
					.accessibilityIdentifier("byokBaseURLField")
				if let problem = shownProblem(baseUrlProblem, fieldValue: baseUrl) {
					FieldProblem(problem: problem)
				}
				gatewayPresetButtons
				TextField("Hare-hosted AI Gateway ID (optional)", text: $gatewayId)
					#if os(iOS)
						.textInputAutocapitalization(.never)
					#endif
					.autocorrectionDisabled()
					.accessibilityIdentifier("byokGatewayIDField")
				if let problem = shownProblem(gatewayIdProblem, fieldValue: gatewayId) {
					FieldProblem(problem: problem)
				}
			} header: {
				Text("Custom Endpoint")
			} footer: {
				Text("A gateway or proxy of your own, which requests go to with your key. Leave blank for the vendor's standard API. It must be OpenAI-compatible, or have an /anthropic path.")
			}
		}
	}

	@ViewBuilder
	private var providerNameField: some View {
		if isRotating {
			LabeledContent("Name in Hare", value: trimmedProvider)
		} else {
			TextField("Name in Hare", text: $provider)
				#if os(iOS)
					.textInputAutocapitalization(.never)
				#endif
				.autocorrectionDisabled()
				.accessibilityIdentifier("byokProviderNameField")
		}
	}

	private var vendorButtons: some View {
		ScrollView(.horizontal, showsIndicators: false) {
			HStack(spacing: 8) {
				ForEach(Self.vendors, id: \.self) { name in
					Button(name) {
						guard !isRotating else { return }
						provider = name
					}
					.buttonStyle(.bordered)
					.controlSize(.small)
					.disabled(isRotating)
					.accessibilityIdentifier("byokVendor-\(name)")
				}
			}
		}
	}

	private var gatewayPresetButtons: some View {
		ScrollView(.horizontal, showsIndicators: false) {
			HStack(spacing: 8) {
				ForEach(Self.gatewayPresets) { preset in
					Button(preset.label) {
						baseUrl = preset.baseUrl
						if !isRotating {
							provider = Self.freeProviderName(preset.provider, existing: existingProviders)
						}
					}
					.buttonStyle(.bordered)
					.controlSize(.small)
					.accessibilityIdentifier("byokGatewayPreset-\(preset.provider)")
				}
			}
		}
	}

	private static func freeProviderName(_ base: String, existing: [String]) -> String {
		if !existing.contains(base) { return base }
		var next = 2
		while existing.contains("\(base)-\(next)") { next += 1 }
		return "\(base)-\(next)"
	}

	/// Reads the account and gateway IDs out of a unified Cloudflare AI Gateway base URL.
	private static func unifiedCloudflareGateway(in baseUrl: String?) -> (accountId: String, gatewayId: String)? {
		guard let raw = baseUrl?.trimmingCharacters(in: .whitespacesAndNewlines),
			let components = URLComponents(string: raw),
			components.scheme == "https",
			components.host == "gateway.ai.cloudflare.com"
		else { return nil }
		let parts = components.path.split(separator: "/").map(String.init)
		guard parts.count == 4, parts[0] == "v1", parts[3] == "compat" else { return nil }
		return (parts[1], parts[2])
	}

	@MainActor
	private func checkConnection() async {
		attempted = true
		guard let firstProblem else {
			await performCheck()
			return
		}
		errorMessage = firstProblem
		checkFeedback = nil
	}

	@MainActor
	private func performCheck() async {
		isChecking = true
		checkFeedback = nil
		errorMessage = nil
		defer { isChecking = false }
		let input = currentInput
		let name = trimmedProvider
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
		attempted = true
		guard let firstProblem else {
			await performSave()
			return
		}
		errorMessage = firstProblem
		checkFeedback = nil
	}

	@MainActor
	private func performSave() async {
		isSaving = true
		errorMessage = nil
		defer { isSaving = false }
		let input = currentInput
		let name = trimmedProvider
		do {
			try await onSave(name, input)
			dismiss()
		} catch {
			errorMessage = input.redact(error.localizedDescription)
		}
	}
}

private struct FieldProblem: View {
	let problem: String

	var body: some View {
		Label(problem, systemImage: "exclamationmark.circle")
			.font(.caption)
			.foregroundStyle(.red)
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
