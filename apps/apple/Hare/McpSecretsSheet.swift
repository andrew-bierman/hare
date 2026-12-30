import HareKit
import HareUI
import SwiftUI

/// Manages per-server static HTTP header secrets for an agent's configured MCP servers.
/// Secrets are write-only: the API never returns them, and the field clears after every request settles.
struct McpSecretsSheet: View {
	let orgID: Org.ID
	let agentID: Agent.ID
	/// Names of the agent's saved MCP servers, in definition order.
	let serverNames: [String]
	let canEdit: Bool

	@Environment(\.dismiss) private var dismiss

	var body: some View {
		NavigationStack {
			Group {
				if serverNames.isEmpty {
					ContentUnavailableView {
						Label("No MCP Servers", systemImage: "powerplug")
					} description: {
						Text("Add and save an MCP server in settings to configure its static HTTP header secret.")
					}
				} else {
					Form {
						ForEach(serverNames, id: \.self) { serverName in
							McpServerSecretSection(
								orgID: orgID,
								agentID: agentID,
								serverName: serverName,
								canEdit: canEdit
							)
						}
					}
					.formStyle(.grouped)
				}
			}
			.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
			.frame(maxWidth: .infinity)
			.navigationTitle("MCP Header Secrets")
			#if os(iOS)
				.navigationBarTitleDisplayMode(.inline)
			#endif
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					HareDismissButton { dismiss() }
				}
			}
			// Single dismissal button in a form sheet: horizontal chrome costs less space than a vertical rail.
			.duoDisablesVerticalToolbar()
		}
		#if os(macOS)
			.frame(minWidth: 460, minHeight: 520)
		#endif
	}
}

/// One configured server's status and write-only secret controls. Header name is public metadata;
/// the secret lives only in local SecureField state until the request settles, then clears.
private struct McpServerSecretSection: View {
	let orgID: Org.ID
	let agentID: Agent.ID
	let serverName: String
	let canEdit: Bool

	@Environment(AppModel.self) private var app
	@State private var status: McpServerSecretStatus?
	@State private var headerName = ""
	@State private var secret = ""
	@State private var isLoading = true
	@State private var loadError: String?
	@State private var isSaving = false
	@State private var isClearing = false
	@State private var showsProblems = false
	@State private var confirmsClear = false
	@State private var feedback: Feedback?
	@State private var isSecretRevealed = false
	@State private var copiedHeader = false
	@State private var copyFeedbackCount = 0
	@State private var presetSelectionCount = 0
	@State private var successFeedbackCount = 0
	@State private var errorFeedbackCount = 0

	private static let headerPresets = [
		"Authorization",
		"X-API-Key",
		"X-Auth-Token",
		"X-Custom-Auth",
	]

	private struct Feedback: Equatable {
		enum Kind: Equatable {
			case success
			case error
		}

		let kind: Kind
		let message: String
	}

	private var problems: McpHeaderSecretProblems {
		McpHeaderSecretRules.problems(headerName: headerName, secret: secret)
	}

	private var configured: Bool { status?.configured == true }
	private var busy: Bool { isSaving || isClearing }
	private var locked: Bool { !canEdit || busy }
	private var canSubmit: Bool { canEdit && !busy && status != nil }
	private var configuredHeaderName: String? {
		guard configured, let name = status?.headerName, !name.isEmpty else { return nil }
		return name
	}

	var body: some View {
		Section {
			if isLoading && status == nil {
				HareSkeletonPlaceholder {
					VStack(alignment: .leading, spacing: HareSpacing.xs) {
						Text("Header secret status")
							.font(HareTypography.body)
						Text("Checking configured header name")
							.font(HareTypography.caption)
					}
					.padding(.vertical, HareSpacing.xs)
				}
			} else if let loadError, status == nil {
				HareInlineErrorView(loadError) {
					Task { await loadStatus() }
				}
			} else {
				statusSummary
				if canEdit {
					ScrollView(.horizontal, showsIndicators: false) {
						HareGlassContainer(spacing: HareSpacing.xs) {
							HStack(spacing: HareSpacing.xs) {
								ForEach(Self.headerPresets, id: \.self) { preset in
									let isSelected =
										headerName.trimmingCharacters(in: .whitespacesAndNewlines)
											.caseInsensitiveCompare(preset) == .orderedSame
									Button(preset) {
										headerName = preset
										presetSelectionCount += 1
									}
									.font(HareTypography.caption.monospaced())
									.controlSize(.small)
									.disabled(locked)
									.accessibilityHint("Sets the HTTP header name to \(preset)")
									.buttonStyle(.bordered)
									.tint(isSelected ? HareColors.accent : nil)
								}
							}
						}
					}
					TextField("Header name", text: $headerName, prompt: Text("Authorization"))
						.autocorrectionDisabled()
						#if os(iOS)
							.textInputAutocapitalization(.never)
						#endif
						.disabled(locked)
						.accessibilityIdentifier("mcpSecretHeaderName-\(serverName)")
					if showsProblems, let problem = problems.headerName {
						Text(problem)
							.font(HareTypography.caption)
							.foregroundStyle(HareColors.error)
					}
					HStack(spacing: HareSpacing.sm) {
						Group {
							if isSecretRevealed {
								TextField(
									"Header secret",
									text: $secret,
									prompt: Text(
										configured ? "Enter a new secret to replace it" : "Enter the secret value")
								)
							} else {
								SecureField(
									"Header secret",
									text: $secret,
									prompt: Text(
										configured ? "Enter a new secret to replace it" : "Enter the secret value")
								)
							}
						}
						.autocorrectionDisabled()
						#if os(iOS)
							.textInputAutocapitalization(.never)
						#endif
						.disabled(locked)
						.accessibilityIdentifier("mcpSecretValue-\(serverName)")

						Button {
							isSecretRevealed.toggle()
						} label: {
							Image(systemName: isSecretRevealed ? "eye.slash" : "eye")
								.foregroundStyle(HareColors.secondaryLabel)
						}
						.buttonStyle(.borderless)
						.disabled(locked)
						.accessibilityLabel(isSecretRevealed ? "Hide secret" : "Show secret")
						.accessibilityHint(
							isSecretRevealed
								? "Masks the header secret while typing"
								: "Reveals the header secret while typing"
						)
					}
					if showsProblems, let problem = problems.secret {
						Text(problem)
							.font(HareTypography.caption)
							.foregroundStyle(HareColors.error)
					}
					HStack(spacing: HareSpacing.sm) {
						Button(configured ? "Update Secret" : "Set Secret", systemImage: "key") {
							Task { await save() }
						}
						.disabled(!canSubmit)
						.accessibilityHint("Saves the static HTTP header secret for \(serverName)")
						if configured {
							Button("Clear Secret", systemImage: "trash", role: .destructive) {
								confirmsClear = true
							}
							.disabled(!canSubmit)
							.accessibilityHint("Removes the stored HTTP header secret for \(serverName)")
						}
					}
					.buttonStyle(.bordered)
				}
				if let feedback {
					Label(
						feedback.message,
						systemImage: feedback.kind == .success
							? "checkmark.circle" : "exclamationmark.triangle"
					)
					.font(HareTypography.footnote)
					.foregroundStyle(feedback.kind == .success ? HareColors.secondaryLabel : HareColors.error)
					.accessibilityIdentifier("mcpSecretFeedback-\(serverName)")
				}
			}
		} header: {
			Text(serverName).font(HareTypography.headline)
		} footer: {
			VStack(alignment: .leading, spacing: HareSpacing.xs) {
				Text(
					"Sent with every request to this MCP server. The stored secret is never shown again; the header name is public metadata."
				)
				if !canEdit {
					Text("Only organization owners and admins can change MCP header secrets.")
				}
			}
		}
		.confirmationDialog(
			"Clear the secret for \(serverName)?",
			isPresented: $confirmsClear,
			titleVisibility: .visible
		) {
			Button("Clear Secret", systemImage: "trash", role: .destructive) {
				Task { await clear() }
			}
			Button("Cancel", role: .cancel) {}
		} message: {
			Text(
				"Requests to this server will no longer send \(configuredHeaderName ?? "the header"). The stored value cannot be recovered."
			)
		}
		.task(id: serverName) {
			await loadStatus()
		}
		.task(id: copiedHeader) {
			guard copiedHeader else { return }
			try? await ContinuousClock().sleep(for: .seconds(1.5))
			guard !Task.isCancelled else { return }
			copiedHeader = false
		}
		.hareSensoryFeedback(.selection, trigger: presetSelectionCount)
		.hareSensoryFeedback(.selection, trigger: copyFeedbackCount)
		.hareSensoryFeedback(.success, trigger: successFeedbackCount)
		.hareSensoryFeedback(.error, trigger: errorFeedbackCount)
	}

	@ViewBuilder
	private var statusSummary: some View {
		HStack(spacing: HareSpacing.sm) {
			HareBadge(
				configured ? "Configured" : "Not configured",
				systemImage: configured ? "checkmark.circle.fill" : "circle",
				tone: configured ? .success : .neutral
			)
			Spacer(minLength: HareSpacing.sm)
			if let configuredHeaderName {
				Text(configuredHeaderName)
					.font(HareTypography.caption.monospaced())
					.foregroundStyle(.secondary)
					.lineLimit(1)
				Button {
					Pasteboard.copy(configuredHeaderName)
					copiedHeader = true
					copyFeedbackCount += 1
				} label: {
					Image(systemName: copiedHeader ? "checkmark" : "doc.on.doc")
						.font(HareTypography.caption)
						.foregroundStyle(copiedHeader ? HareColors.success : HareColors.secondaryLabel)
				}
				.buttonStyle(.borderless)
				.accessibilityLabel(copiedHeader ? "Copied header name" : "Copy header name")
				.accessibilityHint("Copies \(configuredHeaderName) to the clipboard")
			}
		}
	}

	@MainActor
	private func loadStatus() async {
		isLoading = true
		defer { isLoading = false }
		do {
			let next = try await app.client.getMcpServerSecretStatus(
				orgId: orgID, agentId: agentID, serverName: serverName)
			apply(next)
			loadError = nil
		} catch {
			guard !Task.isCancelled else { return }
			loadError = error.localizedDescription
		}
	}

	@MainActor
	private func save() async {
		guard canEdit, !busy, status != nil else { return }
		showsProblems = true
		guard problems.isValid else { return }
		let trimmedHeaderName = headerName.trimmingCharacters(in: .whitespacesAndNewlines)
		let submittedSecret = secret
		feedback = nil
		isSaving = true
		defer {
			isSaving = false
			secret = ""
			isSecretRevealed = false
		}
		do {
			let next = try await app.client.setMcpServerSecret(
				orgId: orgID,
				agentId: agentID,
				serverName: serverName,
				input: McpServerSecretInput(headerName: trimmedHeaderName, secret: submittedSecret)
			)
			status = next
			headerName = next.configured ? (next.headerName ?? trimmedHeaderName) : ""
			showsProblems = false
			successFeedbackCount += 1
			feedback = Feedback(
				kind: .success,
				message:
					"Saved static HTTP header secret for \(serverName) (\(next.headerName ?? trimmedHeaderName))."
			)
		} catch {
			showsProblems = false
			errorFeedbackCount += 1
			feedback = Feedback(
				kind: .error,
				message: McpHeaderSecretRules.redact(error.localizedDescription, secret: submittedSecret)
			)
		}
	}

	@MainActor
	private func clear() async {
		guard canEdit, !busy, status != nil else { return }
		feedback = nil
		isClearing = true
		defer { isClearing = false }
		do {
			let next = try await app.client.clearMcpServerSecret(
				orgId: orgID, agentId: agentID, serverName: serverName)
			apply(next)
			showsProblems = false
			successFeedbackCount += 1
			feedback = Feedback(
				kind: .success,
				message: "Cleared static HTTP header secret for \(serverName)."
			)
		} catch {
			errorFeedbackCount += 1
			feedback = Feedback(
				kind: .error,
				message: McpHeaderSecretRules.redact(error.localizedDescription, secret: secret)
			)
		}
	}

	private func apply(_ next: McpServerSecretStatus) {
		status = next
		headerName = next.configured ? (next.headerName ?? "") : ""
		secret = ""
		isSecretRevealed = false
	}
}
