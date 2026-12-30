import HareKit
import HareUI
import SwiftUI

private typealias Kind = ByokKeyKind

private extension ByokKeyKind {
	var title: String {
		switch self {
		case .cloudflare: "Cloudflare AI Gateway"
		case .provider: "Provider or Custom Gateway"
		}
	}
}

struct ProviderKeyEditorSheet: View {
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
	@State private var presetSelectionCount = 0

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
			.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
			.frame(maxWidth: .infinity)
			.navigationTitle(isRotating ? "Rotate Key" : "Add Provider Key")
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					HareDismissButton("Cancel") { dismiss() }
						.disabled(isBusy)
				}
				ToolbarItem(placement: .confirmationAction) {
					if isSaving {
						ProgressView()
							.controlSize(.small)
							.accessibilityLabel(isRotating ? "Rotating Key" : "Saving Key")
					} else {
						Button(isRotating ? "Rotate" : "Save") {
							Task { await save() }
						}
						.disabled(isBusy)
						.keyboardShortcut("s", modifiers: .command)
						.accessibilityIdentifier("byokSaveButton")
					}
				}
			}
			.interactiveDismissDisabled(isSaving)
			.hareSensoryFeedback(.selection, trigger: form.kind)
			.hareSensoryFeedback(.selection, trigger: presetSelectionCount)
			.sensoryFeedback(.success, trigger: checkFeedback) { _, feedback in
				feedback != nil
			}
			.sensoryFeedback(.error, trigger: errorMessage) { _, error in
				error != nil
			}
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
			HareGlassContainer(spacing: HareSpacing.xs) {
				HStack(spacing: HareSpacing.xs) {
					ForEach(Self.vendors, id: \.self) { name in
						let isSelected = trimmedProvider.caseInsensitiveCompare(name) == .orderedSame
						Button(name) {
							guard !isRotating else { return }
							form.provider = name
							presetSelectionCount += 1
						}
						.buttonStyle(.bordered)
						.tint(isSelected ? HareColors.accent : nil)
						.controlSize(.small)
						.disabled(isRotating)
						.accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
						.accessibilityIdentifier("byokVendor-\(name)")
					}
				}
			}
		}
	}

	private var gatewayPresetButtons: some View {
		ScrollView(.horizontal, showsIndicators: false) {
			HareGlassContainer(spacing: HareSpacing.xs) {
				HStack(spacing: HareSpacing.xs) {
					ForEach(Self.gatewayPresets) { preset in
						let isSelected = trimmed(form.baseUrl).caseInsensitiveCompare(preset.baseUrl) == .orderedSame
						Button(preset.label) {
							form.baseUrl = preset.baseUrl
							if !isRotating {
								form.provider = ByokCatalog.freeProviderName(
									preset.provider, existing: existingProviders)
							}
							presetSelectionCount += 1
						}
						.buttonStyle(.bordered)
						.tint(isSelected ? HareColors.accent : nil)
						.controlSize(.small)
						.accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
						.accessibilityIdentifier("byokGatewayPreset-\(preset.provider)")
					}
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
				errorMessage = submission.input.redact(byokTestFeedback(provider: name, result: result).message)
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

func byokTestFeedback(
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

private struct FieldProblem: View, Equatable {
	let problem: String

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.problem == rhs.problem
	}

	var body: some View {
		Label(problem, systemImage: "exclamationmark.circle")
			.font(HareTypography.caption)
			.foregroundStyle(HareColors.error)
	}
}
