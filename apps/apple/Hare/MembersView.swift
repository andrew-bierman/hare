import HareKit
import HareUI
import SwiftUI

/// Native organization members & invitations view backed by `/api/v1/orgs/:orgId/members` and `/invites`.
struct MembersView: View {
	private enum RoleFilter: String, CaseIterable, Identifiable {
		case all = "All"
		case owner = "Owners"
		case admin = "Managers"
		case member = "Members"
		var id: String { rawValue }
	}

	@Environment(AppModel.self) private var model
	@State private var searchQuery = ""
	@State private var roleFilter: RoleFilter = .all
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

	private var trimmedQuery: String {
		searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
	}

	private func filteredMembers(from members: [OrgMember]) -> [OrgMember] {
		let query = trimmedQuery
		return members.filter { member in
			switch roleFilter {
			case .all:
				break
			case .owner:
				guard member.role == .owner else { return false }
			case .admin:
				guard member.role == .admin else { return false }
			case .member:
				guard member.role == .member else { return false }
			}
			guard !query.isEmpty else { return true }
			return member.name.localizedStandardContains(query)
				|| member.email.localizedStandardContains(query)
				|| member.role.memberLabel.localizedStandardContains(query)
		}
	}

	private func filteredInvitations(from invitations: [OrgInvitation]) -> [OrgInvitation] {
		let query = trimmedQuery
		guard !query.isEmpty else { return invitations }
		return invitations.filter { invite in
			invite.role.memberLabel.localizedStandardContains(query)
				|| invite.id.localizedStandardContains(query)
		}
	}

	var body: some View {
		Group {
			if let data = model.membersData {
				let visibleMembers = filteredMembers(from: data.members)
				let visibleInvites = filteredInvitations(from: data.invitations)
				Form {
					Section("Members") {
						if data.members.count > 1 {
							Picker("Role", selection: $roleFilter) {
								ForEach(RoleFilter.allCases) { filter in
									Text(filter.rawValue).tag(filter)
								}
							}
							.pickerStyle(.segmented)
							.accessibilityLabel("Filter members by role")
						}
						if visibleMembers.isEmpty && !data.members.isEmpty {
							VStack(alignment: .leading, spacing: HareSpacing.sm) {
								Text("No members match the current filter.")
									.font(HareTypography.callout)
									.foregroundStyle(.secondary)
								Button("Clear Filters") {
									searchQuery = ""
									roleFilter = .all
								}
								.buttonStyle(.borderless)
							}
							.padding(.vertical, HareSpacing.xs)
						} else {
							ForEach(visibleMembers) { member in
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
								.equatable()
							}
						}
					}

					if canManage || !data.invitations.isEmpty {
						Section {
							if data.invitations.isEmpty {
								Text("No pending invite links.")
									.foregroundStyle(.secondary)
							} else if visibleInvites.isEmpty {
								Text("No pending invites match \"\(trimmedQuery)\".")
									.font(HareTypography.callout)
									.foregroundStyle(.secondary)
							} else {
								ForEach(visibleInvites) { invite in
									InviteRow(
										invite: invite,
										inviteURL: model.inviteURL(for: invite.id),
										canManage: canManage,
										isRevoking: revokingInviteID == invite.id,
										isCopied: copiedInviteID == invite.id,
										onCopy: { copyInvite(invite.id) },
										onRevoke: { Task { await revokeInvite(invite.id) } }
									)
									.equatable()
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
				.searchable(text: $searchQuery, prompt: "Search members or invites")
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
		.hareSensoryFeedback(.selection, trigger: roleFilter)
		.sensoryFeedback(.success, trigger: copiedInviteID) { _, copied in
			copied != nil
		}
		.sensoryFeedback(.error, trigger: actionError) { _, error in
			error != nil
		}
		.task(id: copiedInviteID) {
			guard copiedInviteID != nil else { return }
			try? await ContinuousClock().sleep(for: .seconds(2))
			guard !Task.isCancelled else { return }
			copiedInviteID = nil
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

private func copyToPasteboard(_ text: String) {
	#if os(iOS)
	UIPasteboard.general.string = text
	#elseif os(macOS)
	NSPasteboard.general.clearContents()
	NSPasteboard.general.setString(text, forType: .string)
	#endif
}

private struct MemberRow: View, Equatable {
	let member: OrgMember
	let actions: MemberActionRules
	let isActing: Bool
	let onChoose: (MemberActionChoice) -> Void

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.member == rhs.member
			&& lhs.actions == rhs.actions
			&& lhs.isActing == rhs.isActing
	}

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

private struct InviteRow: View, Equatable {
	let invite: OrgInvitation
	let inviteURL: URL
	let canManage: Bool
	let isRevoking: Bool
	let isCopied: Bool
	let onCopy: () -> Void
	let onRevoke: () -> Void

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.invite == rhs.invite
			&& lhs.inviteURL == rhs.inviteURL
			&& lhs.canManage == rhs.canManage
			&& lhs.isRevoking == rhs.isRevoking
			&& lhs.isCopied == rhs.isCopied
	}

	var body: some View {
		HStack {
			VStack(alignment: .leading, spacing: HareSpacing.xxs) {
				Text("Invite link (\(invite.role.memberLabel))")
				Text("Expires \(HareISO8601.shortDate(fromISO: invite.expiresAt))")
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
