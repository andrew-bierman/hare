import HareKit
import HareUI
import SwiftUI

/// Lists external OAuth applications authorized by the signed-in user (`GET /api/v1/me/connected-apps`)
/// and allows revoking access (`DELETE /api/v1/me/connected-apps/:consentId`).
struct AccountConnectedAppsView: View {
	@Environment(AppModel.self) private var model
	@State private var searchQuery = ""
	@State private var isLoading = false
	@State private var revokingConsentID: String?
	@State private var pendingRevoke: ConnectedOAuthApp?
	@State private var actionError: String?
	@State private var revokeSuccessCount = 0

	private var filteredApps: [ConnectedOAuthApp] {
		let query = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
		guard !query.isEmpty else { return model.connectedApps }
		return model.connectedApps.filter { app in
			app.displayName.localizedStandardContains(query)
				|| (app.organizationName?.localizedStandardContains(query) ?? false)
				|| app.scopes.contains {
					$0.localizedStandardContains(query)
						|| ConnectedOAuthApp.scopeLabel($0).localizedStandardContains(query)
				}
		}
	}

	var body: some View {
		Group {
			if model.hasLoadedConnectedApps {
				if model.connectedApps.isEmpty {
					ContentUnavailableView {
						Label("No Connected Apps", systemImage: "powerplug")
					} description: {
						Text("When you authorize an MCP client or external app, it will appear here so you can review its permissions or revoke access.")
					}
					.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
					.frame(maxWidth: .infinity, maxHeight: .infinity)
				} else {
					Form {
						Section {
							if filteredApps.isEmpty {
								VStack(alignment: .leading, spacing: HareSpacing.sm) {
									Text("No connected apps match \"\(searchQuery.trimmingCharacters(in: .whitespacesAndNewlines))\".")
										.font(HareTypography.callout)
										.foregroundStyle(.secondary)
									Button("Clear Search") {
										searchQuery = ""
									}
									.buttonStyle(.borderless)
								}
								.padding(.vertical, HareSpacing.xs)
							} else {
								ForEach(filteredApps) { app in
									ConnectedOAuthAppRow(
										app: app,
										isRevoking: revokingConsentID == app.consentId,
										onRevoke: { pendingRevoke = app }
									)
									.equatable()
								}
							}
						} header: {
							Text("Authorized Applications")
						} footer: {
							Text("MCP clients and external apps authorized to act on your behalf. Revoking access immediately invalidates their tokens.")
						}
					}
					.formStyle(.grouped)
					.searchable(text: $searchQuery, prompt: "Search connected apps")
					.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
					.frame(maxWidth: .infinity)
				}
			} else if let error = model.connectedAppsError {
				ContentUnavailableView {
					Label("Couldn't Load Connected Apps", systemImage: "powerplug")
				} description: {
					Text(error)
				} actions: {
					Button("Try Again", systemImage: "arrow.clockwise") {
						Task { await load() }
					}
				}
				.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
				.frame(maxWidth: .infinity, maxHeight: .infinity)
			} else {
				HareSkeletonPlaceholder(isLoading: true) {
					VStack(alignment: .leading, spacing: HareSpacing.md) {
						HareCard {
							VStack(alignment: .leading, spacing: HareSpacing.sm) {
								Text("Connected Application")
									.font(HareTypography.headline)
								Text("Authorized scopes and last updated")
									.font(HareTypography.caption)
							}
							.frame(maxWidth: .infinity, alignment: .leading)
						}
						HareCard {
							VStack(alignment: .leading, spacing: HareSpacing.sm) {
								Text("External MCP Client")
									.font(HareTypography.headline)
								Text("Organization access and token status")
									.font(HareTypography.caption)
							}
							.frame(maxWidth: .infinity, alignment: .leading)
						}
					}
					.padding(HareSpacing.lg)
					.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
				}
				.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
				.accessibilityLabel("Loading connected apps")
			}
		}
		.navigationTitle("Connected Apps")
		#if os(iOS)
			.navigationBarTitleDisplayMode(.inline)
		#endif
		.toolbar {
			ToolbarItem(placement: .primaryAction) {
				Button("Refresh", systemImage: "arrow.clockwise") {
					Task { await load() }
				}
				.labelStyle(.iconOnly)
				.accessibilityLabel("Refresh")
				.accessibilityHint("Reloads connected applications")
				.disabled(isLoading)
				.accessibilityIdentifier("connectedAppsRefreshButton")
			}
		}
		.refreshable {
			await load()
		}
		.task {
			await load()
		}
		.confirmationDialog(
			"Revoke \(pendingRevoke?.displayName ?? "Connected App")?",
			isPresented: Binding(
				get: { pendingRevoke != nil },
				set: { if !$0 { pendingRevoke = nil } }
			),
			titleVisibility: .visible,
			presenting: pendingRevoke
		) { app in
			Button("Revoke Access", role: .destructive) {
				pendingRevoke = nil
				Task { await revoke(app) }
			}
			Button("Cancel", role: .cancel) { pendingRevoke = nil }
		} message: { app in
			Text("Revoking \(app.displayName) immediately invalidates its refresh and access tokens.")
		}
		.alert(
			"Connected Apps",
			isPresented: Binding(
				get: { actionError != nil },
				set: { if !$0 { actionError = nil } }
			)
		) {
			Button("OK", role: .cancel) {}
		} message: {
			Text(actionError ?? "")
		}
		.hareSensoryFeedback(.success, trigger: revokeSuccessCount)
		.sensoryFeedback(.error, trigger: actionError) { _, error in
			error != nil
		}
	}

	@MainActor
	private func load() async {
		guard !isLoading else { return }
		isLoading = true
		defer { isLoading = false }
		await model.loadConnectedApps()
	}

	@MainActor
	private func revoke(_ app: ConnectedOAuthApp) async {
		guard revokingConsentID == nil else { return }
		revokingConsentID = app.consentId
		defer { revokingConsentID = nil }
		do {
			try await model.revokeConnectedApp(consentId: app.consentId)
			revokeSuccessCount += 1
		} catch {
			actionError = error.localizedDescription
		}
	}
}

private struct ConnectedOAuthAppRow: View, Equatable {
	let app: ConnectedOAuthApp
	let isRevoking: Bool
	let onRevoke: () -> Void

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.app == rhs.app && lhs.isRevoking == rhs.isRevoking
	}

	private var updatedLabel: String {
		HareISO8601.shortDate(fromISO: app.updatedAt)
	}

	var body: some View {
		VStack(alignment: .leading, spacing: HareSpacing.xs) {
			HStack(alignment: .firstTextBaseline, spacing: HareSpacing.sm) {
				Text(app.displayName)
					.font(HareTypography.headline)
				if app.clientDisabled {
					HareBadge("Disabled", tone: .neutral)
				}
				Spacer()
				Button("Revoke", systemImage: "trash", role: .destructive, action: onRevoke)
					.buttonStyle(.bordered)
					.controlSize(.small)
					.disabled(isRevoking)
					.accessibilityHint("Revokes OAuth access for \(app.displayName)")
					.accessibilityIdentifier("revokeConnectedApp.\(app.consentId)")
			}
			if !app.scopes.isEmpty {
				Text(app.scopes.map(ConnectedOAuthApp.scopeLabel).joined(separator: " · "))
					.font(HareTypography.subheadline)
					.foregroundStyle(.secondary)
			}
			Text("\(app.organizationName.map { "Organization: \($0)" } ?? "All organizations") · Updated \(updatedLabel)")
				.font(HareTypography.caption)
				.foregroundStyle(.secondary)
		}
		.padding(.vertical, HareSpacing.xs)
		.accessibilityIdentifier("connectedApp.\(app.consentId)")
	}
}

/// Accepts an organization invite link (from a `hare://invite/<id>` / universal deep link or pasted input)
/// via `POST /api/v1/invites/:invitationId/accept`.
struct JoinInviteSheet: View {
	@Environment(AppModel.self) private var model
	@Environment(\.dismiss) private var dismiss
	@State private var inviteInput: String
	@State private var isAccepting = false
	@State private var acceptError: String?
	@State private var pasteFeedbackCount = 0
	let isDeepLink: Bool
	let onDismiss: () -> Void

	init(initialInviteID: String? = nil, isDeepLink: Bool = false, onDismiss: @escaping () -> Void = {}) {
		_inviteInput = State(initialValue: initialInviteID ?? "")
		self.isDeepLink = isDeepLink
		self.onDismiss = onDismiss
	}

	private var resolvedInvitationID: String? {
		InviteDeepLink.invitationID(fromInput: inviteInput)
	}

	var body: some View {
		NavigationStack {
			Form {
				Section {
					TextField("Invite link or code", text: $inviteInput)
						.autocorrectionDisabled()
						#if os(iOS)
							.textInputAutocapitalization(.never)
							.keyboardType(.URL)
						#endif
						.submitLabel(.join)
						.onSubmit {
							if resolvedInvitationID != nil && !isAccepting {
								Task { await accept() }
							}
						}
						.disabled(isAccepting)
						.accessibilityIdentifier("inviteLinkField")
					HStack(spacing: HareSpacing.sm) {
						PasteButton(payloadType: String.self) { items in
							if let first = items.first?.trimmingCharacters(in: .whitespacesAndNewlines),
								!first.isEmpty
							{
								inviteInput = first
								pasteFeedbackCount += 1
							}
						}
						.buttonBorderShape(.capsule)
						.disabled(isAccepting)
						Spacer(minLength: HareSpacing.xs)
						if resolvedInvitationID != nil {
							HareBadge("Invite ready", systemImage: "checkmark.circle.fill", tone: .success)
						}
					}
				} header: {
					Text("Organization Invite")
				} footer: {
					Text(
						isDeepLink
							? "Accept this invitation to join the organization and switch to its workspace."
							: "Paste a Hare invite URL (for example https://…/invite/…) or invitation ID."
					)
				}
				if let acceptError {
					Section {
						HareInlineErrorView(acceptError)
							.accessibilityIdentifier("joinInviteError")
					}
				}
			}
			.formStyle(.grouped)
			.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
			.frame(maxWidth: .infinity)
			.navigationTitle("Join Organization")
			#if os(iOS)
				.navigationBarTitleDisplayMode(.inline)
			#endif
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					HareDismissButton("Cancel") {
						onDismiss()
						dismiss()
					}
					.disabled(isAccepting)
					.accessibilityIdentifier("joinInviteCancelButton")
				}
				ToolbarItem(placement: .confirmationAction) {
					if isAccepting {
						ProgressView()
							.controlSize(.small)
							.accessibilityLabel("Joining Organization")
					} else {
						Button("Join") {
							Task { await accept() }
						}
						.disabled(resolvedInvitationID == nil)
						.keyboardShortcut(.return, modifiers: .command)
						.accessibilityHint("Accepts the organization invite")
						.accessibilityIdentifier("joinInviteConfirmButton")
					}
				}
			}
			.interactiveDismissDisabled(isAccepting)
			.duoDisablesVerticalToolbar()
			.hareSensoryFeedback(.selection, trigger: pasteFeedbackCount)
			.sensoryFeedback(.error, trigger: acceptError) { _, error in
				error != nil
			}
		}
		#if os(macOS)
			.frame(minWidth: 420, minHeight: 240)
		#endif
	}

	@MainActor
	private func accept() async {
		guard !isAccepting, let invitationID = resolvedInvitationID else { return }
		isAccepting = true
		acceptError = nil
		defer { isAccepting = false }
		do {
			_ = try await model.acceptInvite(invitationId: invitationID)
			onDismiss()
			dismiss()
		} catch {
			acceptError = error.localizedDescription
		}
	}
}
