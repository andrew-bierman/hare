import HareKit
import HareUI
import SwiftUI

/// Native organization members & invitations view backed by `/api/v1/orgs/:orgId/members` and `/invites`.
struct MembersView: View {
	@Environment(AppModel.self) private var model
	@State private var isLoading = false
	@State private var isCreatingInvite = false
	@State private var revokingInviteID: String?
	@State private var actionError: String?
	@State private var copiedInviteID: String?
	@State private var pendingAction: MemberActionChoice?
	@State private var actingMemberID: String?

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
							let actions = MemberActionRules.actions(
								viewerUserID: model.user?.id ?? "",
								viewerRole: data.role,
								member: member,
								members: data.members
							)
							MemberRow(
								member: member,
								actions: actions,
								isActing: actingMemberID == member.id
							) { choice in
								pendingAction = choice
							}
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
				HareSkeletonPlaceholder(isLoading: true) {
					VStack(alignment: .leading, spacing: HareSpacing.md) {
						HareCard {
							VStack(alignment: .leading, spacing: HareSpacing.sm) {
								Text("Organization Owner")
									.font(HareTypography.headline)
								Text("owner@example.com")
									.font(HareTypography.caption)
							}
							.frame(maxWidth: .infinity, alignment: .leading)
						}
						HareCard {
							VStack(alignment: .leading, spacing: HareSpacing.sm) {
								Text("Team Member")
									.font(HareTypography.headline)
								Text("member@example.com")
									.font(HareTypography.caption)
							}
							.frame(maxWidth: .infinity, alignment: .leading)
						}
					}
					.padding(HareSpacing.lg)
					.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
				}
				.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
				.accessibilityLabel("Loading members")
			}
		}
		.navigationTitle("Members")
		.toolbar {
			if canManage {
				PinnedTrailingToolbarItem {
					Button("Create Invite Link", systemImage: "link.badge.plus") {
						Task { await createInvite() }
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
		.confirmationDialog(
			confirmationTitle,
			isPresented: Binding(
				get: { pendingAction != nil },
				set: { if !$0 { pendingAction = nil } }
			),
			titleVisibility: .visible,
			presenting: pendingAction
		) { action in
			Button(confirmationButtonTitle(for: action), role: action.isDestructive ? .destructive : nil) {
				pendingAction = nil
				Task { await perform(action) }
			}
			Button("Cancel", role: .cancel) { pendingAction = nil }
		} message: { action in
			Text(confirmationMessage(for: action))
		}
	}

	private var confirmationTitle: String {
		guard let pendingAction else { return "" }
		switch pendingAction {
		case .role(let member, let role):
			return "Make \(memberDisplayName(member)) \(role.memberLabel.lowercased())?"
		case .remove(let member):
			return "Remove \(memberDisplayName(member))?"
		case .leave:
			return "Leave this organization?"
		}
	}

	private func confirmationMessage(for action: MemberActionChoice) -> String {
		switch action {
		case .role(_, let role):
			return roleMeaning(role)
		case .remove:
			return "They lose access to this organization and its agents at once."
		case .leave:
			return "You lose access to its agents at once. Someone has to invite you to come back."
		}
	}

	private func confirmationButtonTitle(for action: MemberActionChoice) -> String {
		switch action {
		case .role(_, let role):
			return "Make \(role.memberLabel.lowercased())"
		case .remove:
			return "Remove"
		case .leave:
			return "Leave organization"
		}
	}

	private func roleMeaning(_ role: OrgRole) -> String {
		switch role {
		case .owner:
			return "Owners can do everything, including removing other owners."
		case .admin:
			return "Managers can change agents and settings, invite people, and manage members who are not owners."
		case .member:
			return "Members can use agents, but not change them or manage people."
		}
	}

	@MainActor
	private func perform(_ action: MemberActionChoice) async {
		guard actingMemberID == nil else { return }
		actingMemberID = action.memberID
		defer { actingMemberID = nil }
		actionError = nil
		do {
			switch action {
			case .role(let member, let role):
				try await model.changeMemberRole(memberID: member.id, role: role)
			case .remove(let member):
				try await model.removeMember(memberID: member.id)
			case .leave:
				try await model.leaveOrganization()
			}
		} catch {
			actionError = error.localizedDescription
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

private enum MemberActionChoice {
	case role(member: OrgMember, role: OrgRole)
	case remove(member: OrgMember)
	case leave(member: OrgMember)

	var memberID: String {
		switch self {
		case .role(let member, _):
			return member.id
		case .remove(let member):
			return member.id
		case .leave(let member):
			return member.id
		}
	}

	var isDestructive: Bool {
		switch self {
		case .role:
			return false
		case .remove, .leave:
			return true
		}
	}
}

private func memberDisplayName(_ member: OrgMember) -> String {
	member.name.isEmpty ? member.email : member.name
}

private struct MemberRow: View {
	let member: OrgMember
	let actions: MemberActionRules
	let isActing: Bool
	let onChoose: (MemberActionChoice) -> Void

	private var person: String { memberDisplayName(member) }

	private var hasMenu: Bool {
		!actions.roles.isEmpty || actions.canRemove || actions.leave != .no
	}

	var body: some View {
		HStack(alignment: .center, spacing: HareSpacing.sm) {
			VStack(alignment: .leading, spacing: HareSpacing.xxs) {
				Text(person)
				Text(member.email)
					.font(HareTypography.caption)
					.foregroundStyle(.secondary)
			}
			Spacer(minLength: HareSpacing.sm)
			HareBadge(
				member.role.memberLabel,
				tone: member.role == .owner ? .info : (member.role == .admin ? .success : .neutral)
			)
			.accessibilityIdentifier("memberRole-\(member.id)")
			if isActing {
				ProgressView()
			} else if hasMenu {
				Menu {
					ForEach(actions.roles, id: \.self) { role in
						Button("Make \(role.memberLabel.lowercased())") {
							onChoose(.role(member: member, role: role))
						}
					}
					if actions.canRemove {
						if !actions.roles.isEmpty { Divider() }
						Button("Remove", role: .destructive) {
							onChoose(.remove(member: member))
						}
					}
					if actions.leave != .no {
						if !actions.roles.isEmpty || actions.canRemove { Divider() }
						Button("Leave organization", role: .destructive) {
							onChoose(.leave(member: member))
						}
						.disabled(actions.leave == .onlyOwner)
						if actions.leave == .onlyOwner {
							Text("You are the only owner. Make someone else an owner first.")
						}
					}
				} label: {
					Image(systemName: "ellipsis.circle")
				}
				.accessibilityLabel("Actions for \(person)")
				.accessibilityIdentifier("memberActions-\(member.id)")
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
			VStack(alignment: .leading, spacing: HareSpacing.xxs) {
				Text("Invite link (\(invite.role.memberLabel))")
				Text("Expires \(OrgDateFormatter.shortDate(fromISO: invite.expiresAt))")
					.font(HareTypography.caption)
					.foregroundStyle(.secondary)
			}
			Spacer()
			Button(isCopied ? "Copied" : "Copy", action: onCopy)
				.buttonStyle(.borderless)
				.accessibilityHint("Copies the invite link to the clipboard")
			ShareLink(item: inviteURL) {
				Image(systemName: "square.and.arrow.up")
			}
			.buttonStyle(.borderless)
			.accessibilityLabel("Share invite link")
			.accessibilityHint("Opens the share sheet for this invite link")
			if canManage {
				Button("Revoke", role: .destructive, action: onRevoke)
					.buttonStyle(.borderless)
					.disabled(isRevoking)
					.accessibilityHint("Revokes this organization invite")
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
			let feedback = testFeedback(provider: provider, result: result)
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
			Text("Add as many provider keys and gateways of your own as you need. A gateway (Cloudflare AI Gateway or your own URL) decides where requests go; a custom model is any model ID you then type in an agent's settings. Hare does not bill model usage that runs on them: your provider does. Keys are encrypted and never shown again. If a saved key stops working, requests fail instead of using your credits.")
		}
	}
}

private func byokDeleteDescription(provider: String) -> String {
	"Agents stop using this key. \(provider) models with a Hare price are billed to your credits instead. Agents using a custom model that relies on this key stop working until you change their model or add a new key. The stored key cannot be recovered."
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
					tone: key.status == .active ? .success : .danger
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

private typealias Kind = ByokKeyKind

private extension ByokKeyKind {
	var title: String {
		switch self {
		case .cloudflare: "Cloudflare AI Gateway"
		case .provider: "Provider or Custom Gateway"
		}
	}
}

private struct ProviderKeyEditorSheet: View {
	enum Mode {
		case add
		case rotate(OrgProviderKey)
	}

	private static let vendors = ByokCatalog.vendors
	private static let gatewayPresets = ByokCatalog.gatewayPresets

	@Environment(\.dismiss) private var dismiss
	@Environment(AppModel.self) private var model

	let mode: Mode
	let onSave: (ByokKeySubmission) async throws -> Void

	@State private var form: ByokKeyForm
	@State private var attempted = false
	@State private var isChecking = false
	@State private var isSaving = false
	@State private var checkFeedback: String?
	@State private var errorMessage: String?

	init(mode: Mode, onSave: @escaping (ByokKeySubmission) async throws -> Void) {
		self.mode = mode
		self.onSave = onSave
		switch mode {
		case .add:
			_form = State(initialValue: ByokKeyForm.initial(kind: .provider))
		case .rotate(let key):
			_form = State(initialValue: ByokKeyForm.rotate(key))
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
		trimmed(form.provider)
	}

	private var problems: ByokKeyProblems {
		form.problems(existingProviders: existingProviders)
	}

	private var isBusy: Bool { isSaving || isChecking }

	private func trimmed(_ value: String) -> String {
		value.trimmingCharacters(in: .whitespacesAndNewlines)
	}

	private func shownProblem(_ problem: String?, fieldValue: String) -> String? {
		guard let problem else { return nil }
		return attempted || !trimmed(fieldValue).isEmpty ? problem : nil
	}

	private var kindSelection: Binding<Kind> {
		Binding(
			get: { form.kind },
			set: { newKind in
				guard newKind != form.kind else { return }
				form = newKind == .cloudflare
					? ByokKeyForm.cloudflare(existingProviders: existingProviders)
					: ByokKeyForm.initial(kind: .provider)
				attempted = false
				checkFeedback = nil
				errorMessage = nil
			}
		)
	}

	var body: some View {
		NavigationStack {
			Form {
				if isRotating {
					Section {
						Text(rotatingDescription)
							.font(.callout)
							.foregroundStyle(.secondary)
					}
				} else {
					Section {
						Picker("What do you want to add?", selection: kindSelection) {
							ForEach(Kind.allCases, id: \.self) { option in
								Text(option.title).tag(option)
							}
						}
						.pickerStyle(.segmented)
						.accessibilityIdentifier("byokKindPicker")
					} footer: {
						Text("This adds a connection: where requests go and whose key pays. It does not choose a model. You pick or type models, including custom ones, in an agent's settings.")
					}
				}

				cloudflareSection
				providerSection

				if let checkFeedback {
					Section {
						Label(checkFeedback, systemImage: "checkmark.circle")
							.foregroundStyle(HareColors.success)
							.accessibilityIdentifier("byokCheckFeedback")
					}
				}

				if let errorMessage {
					Section {
						HareInlineErrorView(errorMessage)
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
						.labelStyle(.iconOnly)
						.accessibilityLabel("Cancel")
				}
				ToolbarItem(placement: .confirmationAction) {
					Button(isRotating ? "Rotate" : "Save") {
						Task { await save() }
					}
					.disabled(isBusy)
					.accessibilityIdentifier("byokSaveButton")
				}
			}
			.hareSensoryFeedback(.success, trigger: checkFeedback != nil)
			.hareSensoryFeedback(.error, trigger: errorMessage != nil)
		}
	}

	private var rotatingDescription: String {
		let base = "Enter a new key for \(trimmedProvider) and choose Rotate to replace the current one."
		if form.kind == .cloudflare {
			return base + " This replaces both the gateway token and the provider key."
		}
		return base
	}

	@ViewBuilder
	private var cloudflareSection: some View {
		if form.kind == .cloudflare {
			Section {
				Text("Routes to every provider your gateway supports: OpenAI, Anthropic, Google, Workers AI, Groq and more. Hare builds the URL for you. Any model your gateway can run is a custom model you can type in an agent's settings.")
					.font(.caption)
					.foregroundStyle(.secondary)
				TextField("Account ID", text: $form.accountId)
					#if os(iOS)
						.textInputAutocapitalization(.never)
					#endif
					.autocorrectionDisabled()
					.accessibilityIdentifier("byokAccountIDField")
				Text("In the Cloudflare dashboard, open AI Gateway. The ID is in the page address.")
					.font(.caption)
					.foregroundStyle(.secondary)
				if let problem = shownProblem(problems.accountId, fieldValue: trimmed(form.accountId)) {
					FieldProblem(problem: problem)
				}
				TextField("Gateway ID", text: $form.cloudflareGatewayId)
					#if os(iOS)
						.textInputAutocapitalization(.never)
					#endif
					.autocorrectionDisabled()
					.accessibilityIdentifier("byokCloudflareGatewayIDField")
				Text("The gateway's name. Every account has one called \"\(ByokCatalog.defaultCloudflareGatewayId)\".")
					.font(.caption)
					.foregroundStyle(.secondary)
				if let problem = shownProblem(problems.cloudflareGatewayId, fieldValue: trimmed(form.cloudflareGatewayId)) {
					FieldProblem(problem: problem)
				}
				SecureField("Gateway Token", text: $form.gatewayToken)
					.autocorrectionDisabled()
					.accessibilityIdentifier("byokCloudflareGatewayTokenField")
				Text("A Cloudflare token with AI Gateway Run permission. It is all you need if your provider keys are stored in the gateway or you pay through Cloudflare.")
					.font(.caption)
					.foregroundStyle(.secondary)
				if let problem = shownProblem(problems.gatewayToken, fieldValue: form.gatewayToken) {
					FieldProblem(problem: problem)
				}
				SecureField("Provider Key (optional)", text: $form.apiKey)
					.autocorrectionDisabled()
					.accessibilityIdentifier("byokAPIKeyField")
				Text("Sent to the provider through the gateway, so only that provider's models will work.")
					.font(.caption)
					.foregroundStyle(.secondary)
				if let problem = shownProblem(problems.apiKey, fieldValue: form.apiKey) {
					FieldProblem(problem: problem)
				}
				providerNameField
				Text("Agents use its models as \(trimmedProvider)/<provider>/<model>.")
					.font(.caption)
					.foregroundStyle(.secondary)
				if let problem = shownProblem(problems.provider, fieldValue: trimmed(form.provider)) {
					FieldProblem(problem: problem)
				}
			} header: {
				Text("Cloudflare AI Gateway")
			}
		}
	}

	@ViewBuilder
	private var providerSection: some View {
		if form.kind == .provider {
			Section {
				TextField("Provider", text: $form.provider)
					#if os(iOS)
						.textInputAutocapitalization(.never)
					#endif
					.autocorrectionDisabled()
					.disabled(isRotating)
					.accessibilityIdentifier("byokProviderField")
				vendorButtons
				if let problem = shownProblem(problems.provider, fieldValue: trimmed(form.provider)) {
					FieldProblem(problem: problem)
				}
				SecureField("Provider Key", text: $form.apiKey)
					.autocorrectionDisabled()
					.accessibilityIdentifier("byokAPIKeyField")
				if let problem = shownProblem(problems.apiKey, fieldValue: form.apiKey) {
					FieldProblem(problem: problem)
				}
			} header: {
				Text("Provider")
			} footer: {
				Text("Pick a vendor, or name your own gateway. Agents use its models as <provider>/<model>.")
			}

			Section {
				TextField("Custom Gateway URL (optional)", text: $form.baseUrl)
					#if os(iOS)
						.textInputAutocapitalization(.never)
						.keyboardType(.URL)
					#endif
					.autocorrectionDisabled()
					.accessibilityIdentifier("byokBaseURLField")
				if let problem = shownProblem(problems.baseUrl, fieldValue: form.baseUrl) {
					FieldProblem(problem: problem)
				}
				gatewayPresetButtons
				TextField("Hare-hosted AI Gateway ID (optional)", text: $form.gatewayId)
					#if os(iOS)
						.textInputAutocapitalization(.never)
					#endif
					.autocorrectionDisabled()
					.accessibilityIdentifier("byokGatewayIDField")
				if let problem = shownProblem(problems.gatewayId, fieldValue: form.gatewayId) {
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
			TextField("Name in Hare", text: $form.provider)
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
						form.provider = name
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
						form.baseUrl = preset.baseUrl
						if !isRotating {
							form.provider = ByokCatalog.freeProviderName(
								preset.provider, existing: existingProviders)
						}
					}
					.buttonStyle(.bordered)
					.controlSize(.small)
					.accessibilityIdentifier("byokGatewayPreset-\(preset.provider)")
				}
			}
		}
	}

	@MainActor
	private func checkConnection() async {
		attempted = true
		guard problems.isEmpty else {
			errorMessage = problems.first
			checkFeedback = nil
			return
		}
		await performCheck()
	}

	@MainActor
	private func performCheck() async {
		isChecking = true
		checkFeedback = nil
		errorMessage = nil
		defer { isChecking = false }
		let submission = form.request()
		let name = submission.provider
		do {
			let result = try await model.checkProviderConnection(provider: name, input: submission.input)
			if result.ok {
				let untested = form.kind == .cloudflare && !trimmed(form.apiKey).isEmpty
					? " The provider key is checked when an agent first uses it."
					: ""
				checkFeedback = "\(name) is connected but not saved yet.\(untested)"
			} else {
				errorMessage = submission.input.redact(testFeedback(provider: name, result: result).message)
			}
		} catch {
			errorMessage = submission.input.redact(error.localizedDescription)
		}
	}

	@MainActor
	private func save() async {
		attempted = true
		guard problems.isEmpty else {
			errorMessage = problems.first
			checkFeedback = nil
			return
		}
		await performSave()
	}

	@MainActor
	private func performSave() async {
		isSaving = true
		errorMessage = nil
		defer { isSaving = false }
		let submission = form.request()
		do {
			try await onSave(submission)
			dismiss()
		} catch {
			errorMessage = submission.input.redact(error.localizedDescription)
		}
	}
}

private func testFeedback(
	provider: String, result: TestOrgProviderKeyResult
) -> (isSuccess: Bool, message: String) {
	if result.ok { return (true, "Key for \(provider) works.") }
	let detail = result.detail.map { " \($0)" } ?? ""
	switch result.reason {
	case "unreachable":
		return (false, "Could not check the \(provider) key: its endpoint is unreachable.\(detail)")
	case "invalid":
		return (false, "The \(provider) key was refused.\(detail)")
	default:
		return (false, "Key for \(provider) is \(result.reason ?? "invalid").")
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
						.labelStyle(.iconOnly)
						.accessibilityLabel("Cancel")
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
	@State private var showsNotificationPreferences = false
	@State private var showsJoinInviteSheet = false
	@State private var unlinkingAccountID: String?
	@State private var linkedAccountError: String?
	@Environment(\.openURL) private var openURL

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
					LabeledContent("Your Role", value: org.role.memberLabel)
				}
				if showsOrgPages {
					ForEach([AppSection.members, .usage], id: \.self) { page in
						NavigationLink(value: page) {
							Label(page.title, systemImage: page.systemImage)
						}
					}
				}
				Button("Join via Invite Link…", systemImage: "link.badge.plus") {
					showsJoinInviteSheet = true
				}
				.accessibilityIdentifier("joinViaInviteButton")
			}
			Section("Authorized Apps") {
				NavigationLink {
					AccountConnectedAppsView()
				} label: {
					Label("Connected Apps", systemImage: "powerplug")
				}
				.accessibilityIdentifier("accountConnectedAppsLink")
			}
			Section {
				if let error = model.linkedAccountsError, model.linkedAccounts.isEmpty {
					Label(error, systemImage: "exclamationmark.triangle")
						.foregroundStyle(.red)
				} else if !model.hasLoadedLinkedAccounts && model.linkedAccounts.isEmpty {
					LoadingRow(title: "Loading linked sign-in methods…")
				} else if model.linkedAccounts.isEmpty {
					Text("No sign-in methods linked yet.")
						.foregroundStyle(.secondary)
				} else {
					let isLastMethod = model.linkedAccounts.count <= 1
					ForEach(model.linkedAccounts) { account in
						LabeledContent {
							Button("Unlink") {
								Task { await unlink(account) }
							}
							.disabled(isLastMethod || unlinkingAccountID != nil)
							.accessibilityIdentifier("unlinkAccountButton-\(account.providerId)")
						} label: {
							Label(account.providerDisplayName, systemImage: account.providerSystemImage)
						}
					}
				}
				if let linkedAccountError {
					Label(linkedAccountError, systemImage: "exclamationmark.triangle")
						.foregroundStyle(.red)
				}
				Button("Manage or Link on Web", systemImage: "safari") {
					openURL(model.serverURL.appending(path: "account"))
				}
				.accessibilityIdentifier("manageLinkedAccountsWebButton")
			} header: {
				Text("Linked Sign-In Methods")
			} footer: {
				Text("Sign-in methods connected to your account. Keep at least one so you can get back in.")
			}
			Section("Notifications") {
				Button("Notification Preferences", systemImage: "bell.badge") {
					showsNotificationPreferences = true
				}
				.accessibilityIdentifier("notificationPreferencesButton")
			}
			Section("Support") {
				NavigationLink {
					SupportView()
				} label: {
					Label("Help & Support", systemImage: "questionmark.circle")
				}
				.accessibilityIdentifier("supportLink")
			}
			if model.isPlatformAdmin {
				Section("Administration") {
					NavigationLink {
						AdminView()
					} label: {
						Label("Platform Admin", systemImage: "shield.lefthalf.filled")
					}
					.accessibilityIdentifier("platformAdminLink")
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
						HareInlineErrorView(deleteError)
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
		.task {
			async let admin: Void = model.checkPlatformAdmin()
			async let linked: Void = model.loadLinkedAccounts()
			_ = await (admin, linked)
		}
		.sheet(isPresented: $showsNotificationPreferences) {
			NotificationPreferencesSheet()
		}
		.sheet(isPresented: $showsJoinInviteSheet) {
			JoinInviteSheet {
				showsJoinInviteSheet = false
			}
			.environment(model)
		}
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

	@MainActor
	private func unlink(_ account: LinkedAccount) async {
		guard unlinkingAccountID == nil else { return }
		linkedAccountError = nil
		unlinkingAccountID = account.id
		defer { unlinkingAccountID = nil }
		do {
			try await model.unlinkAccount(accountId: account.id)
		} catch {
			linkedAccountError = error.localizedDescription
		}
	}
}
