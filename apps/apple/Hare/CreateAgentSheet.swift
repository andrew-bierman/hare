import HareKit
import HareUI
import SwiftUI

extension AppModel {
	/// Owners and admins can create agents, pause or resume them, and manage skills; every member chats.
	var canManageAgents: Bool {
		guard let role = selectedOrg?.role else { return false }
		return role == .owner || role == .admin
	}
}

/// Native "New Agent" sheet: pick an offered template, name the agent, and choose a chat model.
struct CreateAgentSheet: View {
	let orgID: Org.ID
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@State private var options: AgentOptions?
	@State private var unlistedByokModels: [AgentOptions.ByokModel] = []
	@State private var loadError: String?
	@State private var isLoading = false
	@State private var templateID = ""
	@State private var name = ""
	@State private var modelID = ""
	@State private var isCreating = false
	@State private var createError: String?
	@State private var showsCreateError = false
	@State private var createdFeedbackCount = 0
	@State private var errorFeedbackCount = 0

	private static let maxNameLength = 80

	private var canCreate: Bool {
		!templateID.isEmpty
			&& !modelID.isEmpty
			&& !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
			&& !isCreating
	}

	private var templateDescription: String? {
		options?.templates.first { $0.id == templateID }?.description
	}

	private var selectedByokModel: AgentOptions.ByokModel? {
		unlistedByokModels.first { $0.id == modelID }
	}

	var body: some View {
		NavigationStack {
			content
				.navigationTitle("New Agent")
				#if os(iOS)
					.navigationBarTitleDisplayMode(.inline)
				#endif
				.toolbar {
					ToolbarItem(placement: .cancellationAction) {
						HareDismissButton("Cancel") { dismiss() }
							.accessibilityHint("Dismisses without creating an agent")
							.disabled(isCreating)
					}
					ToolbarItemGroup(placement: .confirmationAction) {
						if isCreating {
							ProgressView()
								.controlSize(.small)
								.accessibilityLabel("Creating agent")
						}
						Button("Create") { Task { await create() } }
							.disabled(!canCreate)
							.keyboardShortcut(.return, modifiers: .command)
							.accessibilityHint("Creates the new agent")
					}
				}
				.interactiveDismissDisabled(isCreating)
				.hareSensoryFeedback(.selection, trigger: templateID)
				.hareSensoryFeedback(.success, trigger: createdFeedbackCount)
				.hareSensoryFeedback(.error, trigger: errorFeedbackCount)
				.alert("Couldn't Create Agent", isPresented: $showsCreateError) {
					Button("OK", role: .cancel) {}
				} message: {
					Text(createError ?? "")
				}
				.task { await loadOptions() }
		}
		#if os(macOS)
			.frame(minWidth: 460, minHeight: 420)
		#endif
	}

	@ViewBuilder
	private var content: some View {
		if let options {
			let byokModels = unlistedByokModels
			if options.models.isEmpty, byokModels.isEmpty {
				ContentUnavailableView {
					Label("No Models Available", systemImage: "cpu")
				} description: {
					Text("Hare is still loading its model catalog. Try again in a few minutes.")
				}
				.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
				.frame(maxWidth: .infinity)
			} else {
				Form {
					Section {
						Picker("Template", selection: $templateID) {
							ForEach(options.templates, id: \.id) { template in
								Text(template.title).tag(template.id)
							}
						}
						.disabled(isCreating)
					} header: {
						Text("Template")
					} footer: {
						if let templateDescription {
							Text(templateDescription)
						}
					}
					Section {
						TextField("Name", text: $name, prompt: Text("Agent name"))
							.disabled(isCreating)
							.accessibilityIdentifier("newAgentName")
							.onChange(of: name) { _, newValue in
								if newValue.count > Self.maxNameLength {
									name = String(newValue.prefix(Self.maxNameLength))
								}
							}
					} header: {
						HStack {
							Text("Name")
							Spacer(minLength: HareSpacing.xs)
							Text("\(name.count)/\(Self.maxNameLength)")
								.font(HareTypography.caption2.monospacedDigit())
								.foregroundStyle(
									name.count >= Self.maxNameLength - 8
										? HareColors.warning : HareColors.secondaryLabel
								)
						}
					}
					Section {
						Picker("Model", selection: $modelID) {
							ForEach(options.models, id: \.id) { model in
								Text(model.label).tag(model.id)
							}
							ForEach(byokModels, id: \.id) { model in
								Text("\(model.label) \(model.hasKey ? "(your key)" : "(needs provider key)")")
									.tag(model.id)
							}
						}
						.disabled(isCreating)
						.accessibilityIdentifier("newAgentModel")
						if let selectedByokModel, !selectedByokModel.hasKey {
							Label(
								"Add this provider's API key in Usage → Provider Keys before chatting.",
								systemImage: "key.slash"
							)
							.font(HareTypography.caption)
							.foregroundStyle(HareColors.warning)
						}
					} header: {
						Text("Model")
					} footer: {
						Text(
							"Prices are catalog rates, before any markup your organization is charged. A model on your own provider key is billed by its provider."
						)
					}
				}
				.formStyle(.grouped)
				.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
				.frame(maxWidth: .infinity)
				.onChange(of: templateID) { _, newValue in
					guard let modelId = templateModelID(newValue), hasModel(modelId) else { return }
					modelID = modelId
				}
			}
		} else if let loadError {
			ContentUnavailableView {
				Label("Couldn't Load Templates and Models", systemImage: "exclamationmark.triangle")
			} description: {
				Text(loadError)
			} actions: {
				Button("Try Again", systemImage: "arrow.clockwise") { Task { await loadOptions() } }
					.disabled(isLoading)
					.accessibilityHint("Reloads available templates and models")
			}
			.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
			.frame(maxWidth: .infinity)
		} else {
			Form {
				Section {
					ForEach(0..<3, id: \.self) { _ in
						HareSkeletonPlaceholder {
							VStack(alignment: .leading, spacing: HareSpacing.xs) {
								Text("Agent Name")
									.font(HareTypography.body)
								Text("Template and model")
									.font(HareTypography.caption)
							}
							.padding(.vertical, HareSpacing.xs)
						}
					}
				}
			}
			.formStyle(.grouped)
			.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
			.frame(maxWidth: .infinity)
			.accessibilityLabel("Loading templates and models")
		}
	}

	private func templateModelID(_ id: String) -> String? {
		options?.templates.first { $0.id == id }?.modelId
	}

	private func hasModel(_ id: String) -> Bool {
		guard let options else { return false }
		return modelExists(in: options, id: id)
	}

	private func modelExists(in options: AgentOptions, id: String) -> Bool {
		options.models.contains { $0.id == id } || options.byokModels.contains { $0.id == id }
	}

	@MainActor
	private func loadOptions() async {
		guard !isLoading else { return }
		isLoading = true
		defer { isLoading = false }
		do {
			let loaded = try await app.client.agentOptions(orgId: orgID)
			apply(loaded)
			loadError = nil
		} catch {
			loadError = error.localizedDescription
		}
	}

	@MainActor
	private func apply(_ loaded: AgentOptions) {
		options = loaded
		let listedModelIDs = Set(loaded.models.map(\.id))
		unlistedByokModels = loaded.byokModels.filter { !listedModelIDs.contains($0.id) }
		if templateID.isEmpty || !loaded.templates.contains(where: { $0.id == templateID }) {
			if let first = loaded.templates.first {
				templateID = first.id
				if name.isEmpty { name = first.title }
			}
		}
		let templateModel = templateModelID(templateID)
		if modelID.isEmpty || !modelExists(in: loaded, id: modelID) {
			if let templateModel, modelExists(in: loaded, id: templateModel) {
				modelID = templateModel
			} else if let firstModel = loaded.models.first?.id ?? loaded.byokModels.first?.id {
				modelID = firstModel
			}
		}
	}

	@MainActor
	private func create() async {
		let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
		guard canCreate, !trimmedName.isEmpty else { return }
		isCreating = true
		defer { isCreating = false }
		do {
			_ = try await app.client.createAgent(
				orgId: orgID, templateId: templateID, name: trimmedName, modelId: modelID)
			createdFeedbackCount += 1
			await app.loadAgents()
			dismiss()
		} catch {
			createError = error.localizedDescription
			errorFeedbackCount += 1
			showsCreateError = true
		}
	}
}
