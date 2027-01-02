import HareKit
import HareUI
import SwiftUI

/// Manages an agent's inbound Standard Webhooks endpoint: inspect its URL and last delivery,
/// create or rotate the one-time signing secret, toggle delivery, and delete with confirmation.
struct AgentWebhookSheet: View {
	let orgID: Org.ID
	let agent: Agent
	let canEdit: Bool
	/// The saved workflow whose trigger is `webhook`, if one exists.
	let workflow: String?

	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@State private var webhook: AgentWebhook?
	@State private var isLoading = false
	@State private var loadError: String?
	@State private var actionError: String?
	@State private var isWorking = false
	@State private var revealedSecret: String?
	@State private var copiedTarget: CopyTarget?
	@State private var confirmsRotate = false
	@State private var confirmsDelete = false
	@State private var actionSuccessCount = 0

	private enum CopyTarget {
		case url
		case secret
	}

	var body: some View {
		NavigationStack {
			List {
				if let loadError {
					Section {
						HareInlineErrorView(loadError) {
							Task { await load() }
						}
					}
				}
				if let webhook {
					if let revealedSecret {
						secretSection(revealedSecret)
					}
					if webhook.configured {
						configuredSections(webhook)
					} else {
						unconfiguredSection
					}
				}
			}
			.overlay {
				if webhook == nil && isLoading {
					List {
						HareSkeletonPlaceholder(isLoading: true) {
							VStack(alignment: .leading, spacing: HareSpacing.sm) {
								HareListRow(title: "Loading webhook endpoint", subtitle: "Delivery URL and signing secret")
								HareListRow(title: "Loading recent delivery", subtitle: "Status and timestamp")
							}
						}
					}
					.accessibilityLabel("Loading webhook")
				}
			}
			.refreshable { await load() }
			.navigationTitle("Webhook")
			#if os(iOS)
				.navigationBarTitleDisplayMode(.inline)
			#endif
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					HareDismissButton { dismiss() }
				}
				if isWorking {
					ToolbarItem(placement: .primaryAction) {
						ProgressView()
							.controlSize(.small)
							.accessibilityLabel("Updating webhook")
					}
				}
			}
			.confirmationDialog(
				"Rotate Signing Secret?",
				isPresented: $confirmsRotate,
				titleVisibility: .visible
			) {
				Button("Rotate Secret", systemImage: "arrow.triangle.2.circlepath", role: .destructive) {
					Task { await createOrRotate() }
				}
				Button("Cancel", systemImage: "xmark", role: .cancel) {}
			} message: {
				Text(
					"The current secret stops working right away. Update every sender with the new secret after rotating."
				)
			}
			.confirmationDialog(
				"Delete Webhook Endpoint?",
				isPresented: $confirmsDelete,
				titleVisibility: .visible
			) {
				Button("Delete Webhook", systemImage: "trash", role: .destructive) {
					Task { await delete() }
				}
				Button("Cancel", systemImage: "xmark", role: .cancel) {}
			} message: {
				Text("Its URL and signing secret stop working right away, and its delivery history is removed. This cannot be undone.")
			}
			.alert(
				"Couldn't Update Webhook",
				isPresented: Binding(
					get: { actionError != nil },
					set: { if !$0 { actionError = nil } }
				)
			) {
				Button("OK", role: .cancel) {}
			} message: {
				Text(actionError ?? "")
			}
			.task { await load() }
			.task(id: copiedTarget) {
				guard copiedTarget != nil else { return }
				try? await ContinuousClock().sleep(for: .seconds(1.5))
				guard !Task.isCancelled else { return }
				copiedTarget = nil
			}
			.hareSensoryFeedback(.selection, trigger: copiedTarget)
			.hareSensoryFeedback(.success, trigger: actionSuccessCount)
			.hareSensoryFeedback(.error, trigger: actionError != nil)
		}
		.duoDisablesVerticalToolbar()
		#if os(macOS)
			.frame(minWidth: 460, minHeight: 420)
		#endif
	}

	@ViewBuilder
	private func secretSection(_ secret: String) -> some View {
		Section {
			VStack(alignment: .leading, spacing: HareSpacing.xs) {
				Label("Copy your signing secret now", systemImage: "key.fill")
					.font(HareTypography.headline)
				Text("This secret is shown only once. Leaving this sheet hides it for good.")
					.font(HareTypography.caption)
					.foregroundStyle(.secondary)
			}
			HStack(alignment: .center, spacing: HareSpacing.sm) {
				Text(secret)
					.font(HareTypography.caption.monospaced())
					.textSelection(.enabled)
					.accessibilityIdentifier("webhook.secret")
				Spacer(minLength: HareSpacing.sm)
				Button(
					copiedTarget == .secret ? "Copied" : "Copy",
					systemImage: copiedTarget == .secret ? "checkmark" : "doc.on.doc"
				) {
					copy(secret, as: .secret)
				}
				.buttonStyle(.borderless)
				.accessibilityHint("Copies the one-time webhook signing secret to the clipboard")
				.accessibilityIdentifier("webhook.copySecret")
			}
			Button("I've Saved It", systemImage: "checkmark") {
				revealedSecret = nil
				if copiedTarget == .secret { copiedTarget = nil }
			}
			.accessibilityHint("Hides the signing secret after you have stored it safely")
			.accessibilityIdentifier("webhook.secretSaved")
		} header: {
			Text("Signing Secret")
		} footer: {
			Text(
				"Use this secret to verify the webhook-signature header on incoming deliveries. Store it somewhere safe before leaving."
			)
		}
	}

	@ViewBuilder
	private func configuredSections(_ webhook: AgentWebhook) -> some View {
		Section {
			if let url = webhook.url {
				VStack(alignment: .leading, spacing: HareSpacing.xs) {
					Text("Endpoint URL")
						.font(HareTypography.caption)
						.foregroundStyle(.secondary)
					Text(url)
						.font(HareTypography.caption.monospaced())
						.textSelection(.enabled)
						.accessibilityIdentifier("webhook.url")
				}
				Button(
					copiedTarget == .url ? "Copied URL" : "Copy URL",
					systemImage: copiedTarget == .url ? "checkmark" : "doc.on.doc"
				) {
					copy(url, as: .url)
				}
				.buttonStyle(.borderless)
				.accessibilityHint("Copies the webhook endpoint URL to the clipboard")
				.accessibilityIdentifier("webhook.copyURL")
			} else {
				Text("Endpoint URL unavailable.")
					.font(HareTypography.callout)
					.foregroundStyle(.secondary)
			}
		} header: {
			Text("Inbound Webhooks")
		} footer: {
			Text(
				"Receive signed Standard Webhooks POST requests (webhook-id, webhook-timestamp, and webhook-signature) here."
			)
		}

		Section {
			Toggle(
				"Enabled",
				isOn: Binding(
					get: { webhook.enabled },
					set: { enabled in Task { await setEnabled(enabled) } }
				)
			)
			.disabled(!canEdit || isWorking)
			.accessibilityIdentifier("webhook.enabled")
		} header: {
			Text("Delivery")
		} footer: {
			Text(eventsDescription)
		}

		Section {
			LabeledContent("Last delivery") {
				HareBadge(
					deliveryStatusLabel(webhook.lastStatus),
					systemImage: deliveryStatusSymbol(webhook.lastStatus),
					tone: deliveryStatusBadgeTone(webhook.lastStatus)
				)
			}
			if let received = webhook.lastReceivedAt {
				LabeledContent("Last received", value: HareISO8601.shortDate(fromISO: received))
			}
			if let rejected = webhook.lastRejectedAt, let reason = webhook.lastRejectionReason {
				LabeledContent("Last rejected", value: HareISO8601.shortDate(fromISO: rejected))
				LabeledContent("Rejection reason", value: reason.label)
			}
			if let updated = webhook.updatedAt {
				LabeledContent("Updated", value: HareISO8601.shortDate(fromISO: updated))
			}
		} header: {
			Text("Activity")
		}

		if canEdit {
			Section {
				Button("Rotate Secret", systemImage: "arrow.triangle.2.circlepath") {
					confirmsRotate = true
				}
				.disabled(isWorking)
				.accessibilityHint("Generates a new signing secret and invalidates the current one")
				.accessibilityIdentifier("webhook.rotate")
				Button("Delete Webhook", systemImage: "trash", role: .destructive) {
					confirmsDelete = true
				}
				.disabled(isWorking)
				.accessibilityHint("Deletes this webhook endpoint and its delivery history")
				.accessibilityIdentifier("webhook.delete")
			} footer: {
				Text("Rotating replaces the signing secret immediately. Deleting removes the endpoint and its replay history.")
			}
		}
	}

	@ViewBuilder
	private var unconfiguredSection: some View {
		Section {
			if canEdit {
				Button("Create Webhook", systemImage: "plus") {
					Task { await createOrRotate() }
				}
				.disabled(isWorking)
				.accessibilityHint("Creates an inbound webhook endpoint and generates its signing secret")
				.accessibilityIdentifier("webhook.create")
			} else {
				Label(
					"Only organization owners and admins can create a webhook endpoint.",
					systemImage: "lock"
				)
				.font(HareTypography.subheadline)
				.foregroundStyle(.secondary)
			}
		} header: {
			Text("Inbound Webhooks")
		} footer: {
			Text(eventsDescription)
		}
	}

	private var eventsDescription: String {
		if let workflow, !workflow.isEmpty {
			return "Signed deliveries start the \(workflow) workflow with the event payload as input."
		}
		return "Signed deliveries wake this agent in your main thread. Events that arrive during a voice call wait until the call ends."
	}

	@MainActor
	private func load() async {
		guard !isLoading, !isWorking else { return }
		if webhook == nil { loadError = nil }
		isLoading = true
		defer { isLoading = false }
		do {
			webhook = try await app.client.getAgentWebhook(orgId: orgID, agentId: agent.id)
			loadError = nil
		} catch {
			loadError = error.localizedDescription
		}
	}

	@MainActor
	private func createOrRotate() async {
		guard canEdit, !isWorking else { return }
		isWorking = true
		defer { isWorking = false }
		do {
			let created = try await app.client.createOrRotateAgentWebhook(
				orgId: orgID, agentId: agent.id)
			webhook = created.endpoint
			revealedSecret = created.secret
			copiedTarget = nil
			loadError = nil
			actionSuccessCount += 1
		} catch {
			actionError = error.localizedDescription
		}
	}

	@MainActor
	private func setEnabled(_ enabled: Bool) async {
		guard canEdit, !isWorking, let current = webhook else { return }
		isWorking = true
		webhook = current.settingEnabled(enabled)
		defer { isWorking = false }
		do {
			webhook = try await app.client.setAgentWebhookEnabled(
				orgId: orgID, agentId: agent.id, enabled: enabled)
			actionSuccessCount += 1
		} catch {
			webhook = current
			actionError = error.localizedDescription
		}
	}

	@MainActor
	private func delete() async {
		guard canEdit, !isWorking else { return }
		isWorking = true
		defer { isWorking = false }
		do {
			_ = try await app.client.deleteAgentWebhook(orgId: orgID, agentId: agent.id)
			webhook = .unconfigured
			revealedSecret = nil
			copiedTarget = nil
			actionSuccessCount += 1
		} catch {
			actionError = error.localizedDescription
		}
	}

	private func copy(_ text: String, as target: CopyTarget) {
		Pasteboard.copy(text)
		copiedTarget = target
	}
}

private func deliveryStatusLabel(_ status: WebhookDelivery?) -> String {
	switch status {
	case .accepted: "Accepted"
	case .duplicate: "Duplicate ignored"
	case .rejected: "Rejected"
	case .unknown(let value): value.isEmpty ? "Unknown" : value
	case nil: "No deliveries yet"
	}
}

private func deliveryStatusSymbol(_ status: WebhookDelivery?) -> String {
	switch status {
	case .accepted: "checkmark.circle.fill"
	case .duplicate: "arrow.triangle.2.circlepath.circle.fill"
	case .rejected: "xmark.octagon.fill"
	case .unknown, nil: "circle"
	}
}

private func deliveryStatusBadgeTone(_ status: WebhookDelivery?) -> HareBadgeTone {
	switch status {
	case .accepted: .success
	case .duplicate: .warning
	case .rejected: .error
	case .unknown, nil: .neutral
	}
}
