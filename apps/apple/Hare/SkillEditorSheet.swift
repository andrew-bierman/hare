import HareKit
import HareUI
import SwiftUI

/// Creates a skill from `/slug` or updates the existing skill with that slug.
struct SkillEditorSheet: View {
	private enum BodyMode: String, CaseIterable, Identifiable {
		case edit = "Edit"
		case preview = "Preview"
		var id: String { rawValue }
	}

	let orgID: Org.ID
	let agent: Agent
	let canEdit: Bool
	let existing: AgentSkill?
	let onSaved: () -> Void
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@State private var slug: String
	@State private var title: String
	@State private var summary: String
	@State private var bodyText: String
	@State private var bodyMode: BodyMode = .edit
	@State private var isSaving = false
	@State private var saveError: String?
	@State private var showsSaveError = false

	init(
		orgID: Org.ID,
		agent: Agent,
		canEdit: Bool,
		existing: AgentSkill?,
		onSaved: @escaping () -> Void
	) {
		self.orgID = orgID
		self.agent = agent
		self.canEdit = canEdit
		self.existing = existing
		self.onSaved = onSaved
		_slug = State(initialValue: existing?.slug ?? "")
		_title = State(initialValue: existing?.title ?? "")
		_summary = State(initialValue: existing?.description ?? "")
		_bodyText = State(initialValue: existing?.body ?? "")
	}

	private var normalizedSlug: String {
		normalizeSkillSlug(slug)
	}

	private var trimmedTitle: String {
		title.trimmingCharacters(in: .whitespacesAndNewlines)
	}

	private var trimmedSummary: String {
		summary.trimmingCharacters(in: .whitespacesAndNewlines)
	}

	private var trimmedBody: String {
		bodyText.trimmingCharacters(in: .whitespacesAndNewlines)
	}

	private var canSave: Bool {
		canEdit
			&& isValidSkillSlug(normalizedSlug)
			&& !trimmedTitle.isEmpty
			&& !trimmedSummary.isEmpty
			&& !trimmedBody.isEmpty
			&& !isSaving
	}

	var body: some View {
		NavigationStack {
			Form {
				Section {
					TextField("Slug", text: $slug, prompt: Text("weekly-status"))
						.autocorrectionDisabled()
						#if os(iOS)
							.textInputAutocapitalization(.never)
						#endif
						.disabled(!canEdit || isSaving || existing != nil)
						.accessibilityIdentifier("skillSlug")
				} header: {
					Text("Slash Command")
				} footer: {
					VStack(alignment: .leading, spacing: HareSpacing.xxs) {
						Text("Invoked as /\(normalizedSlug.isEmpty ? "slug" : normalizedSlug) in chat.")
						if existing != nil {
							Text("The slug can't be changed after the skill is created.")
						} else if !slug.isEmpty, !isValidSkillSlug(normalizedSlug) {
							Text("Slugs use lowercase letters, numbers, and hyphens, starting with a letter (max 48 characters).")
								.foregroundStyle(.red)
						}
					}
				}
				Section("Title") {
					TextField("Title", text: $title, prompt: Text("Weekly Status"))
						.disabled(!canEdit || isSaving)
						.accessibilityIdentifier("skillTitle")
				}
				Section("Description") {
					TextField("Description", text: $summary, prompt: Text("Draft a concise weekly status update."))
						.disabled(!canEdit || isSaving)
						.accessibilityIdentifier("skillDescription")
				}
				Section("Markdown Instructions") {
					if !trimmedBody.isEmpty {
						Picker("Instructions View", selection: $bodyMode) {
							ForEach(BodyMode.allCases) { option in
								Text(option.rawValue).tag(option)
							}
						}
						.pickerStyle(.segmented)
						.accessibilityLabel("Markdown instructions view mode")
						.accessibilityIdentifier("skillBodyModePicker")
					}
					if bodyMode == .preview, !trimmedBody.isEmpty {
						MarkdownBlockView(text: bodyText)
							.equatable()
							.padding(.vertical, HareSpacing.xs)
							.accessibilityIdentifier("skillBodyPreview")
					} else {
						TextEditor(text: $bodyText)
							.frame(minHeight: 120)
							.disabled(!canEdit || isSaving)
							.accessibilityIdentifier("skillBody")
					}
				}
			}
			.formStyle(.grouped)
			.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
			.frame(maxWidth: .infinity)
			.navigationTitle(existing == nil ? "New Skill" : (canEdit ? "Edit Skill" : "Skill"))
			#if os(iOS)
				.navigationBarTitleDisplayMode(.inline)
			#endif
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					HareDismissButton(canEdit ? "Cancel" : "Done") { dismiss() }
						.disabled(isSaving)
				}
				if canEdit {
					ToolbarItem(placement: .confirmationAction) {
						if isSaving {
							ProgressView()
								.controlSize(.small)
								.accessibilityLabel("Saving Skill")
						} else {
							Button("Save") { Task { await save() } }
								.disabled(!canSave)
								.keyboardShortcut("s", modifiers: .command)
						}
					}
				}
			}
			.interactiveDismissDisabled(isSaving)
			.alert("Couldn't Save Skill", isPresented: $showsSaveError) {
				Button("OK", role: .cancel) {}
			} message: {
				Text(saveError ?? "")
			}
			.hareSensoryFeedback(.selection, trigger: bodyMode)
			.sensoryFeedback(.error, trigger: showsSaveError) { _, shown in
				shown
			}
		}
		.modifier(SingleButtonToolbarAdaptation(disablesVertical: !canEdit))
		#if os(macOS)
			.frame(minWidth: 460, minHeight: 460)
		#endif
	}

	@MainActor
	private func save() async {
		guard canSave else { return }
		isSaving = true
		defer { isSaving = false }
		let input = AgentSkillInput(
			title: trimmedTitle,
			description: trimmedSummary,
			body: trimmedBody
		)
		do {
			_ = try await app.client.saveAgentSkill(
				orgId: orgID, agentId: agent.id, slug: normalizedSlug, input: input)
			onSaved()
			dismiss()
		} catch {
			saveError = error.localizedDescription
			showsSaveError = true
		}
	}
}

/// Mirrors `@hare/kit`'s `normalizeSkillSlug`: trim, lowercase, split on non-alphanumerics, join with hyphens.
private func normalizeSkillSlug(_ raw: String) -> String {
	var result: [UInt8] = []
	result.reserveCapacity(raw.utf8.count)
	var pendingHyphen = false
	for byte in raw.utf8 {
		let lower: UInt8? = if byte >= 65 && byte <= 90 {
			byte + 32
		} else if (byte >= 97 && byte <= 122) || (byte >= 48 && byte <= 57) {
			byte
		} else {
			nil
		}
		if let lower {
			if pendingHyphen && !result.isEmpty {
				result.append(45)
			}
			pendingHyphen = false
			result.append(lower)
		} else if !result.isEmpty {
			pendingHyphen = true
		}
	}
	return String(decoding: result, as: UTF8.self)
}

/// Mirrors `@hare/kit`'s `SKILL_SLUG_REGEX`: lowercase letter followed by 0–47 lowercase letters, digits or hyphens.
private func isValidSkillSlug(_ slug: String) -> Bool {
	let scalars = Array(slug.unicodeScalars)
	guard (1...48).contains(scalars.count),
		let first = scalars.first,
		(97...122).contains(first.value)
	else { return false }
	return scalars.allSatisfy { scalar in
		(97...122).contains(scalar.value)
			|| (48...57).contains(scalar.value)
			|| scalar.value == 45
	}
}
