import HareKit
import HareUI
import SwiftUI

/// Manages an agent's reusable `/slug` markdown skills: list active skills, create or update one, and delete.
struct SkillsSheet: View {
	let orgID: Org.ID
	let agent: Agent
	let canEdit: Bool
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@State private var skills: [AgentSkill] = []
	@State private var isLoading = false
	@State private var loadError: String?
	@State private var actionError: String?
	@State private var editorTarget: SkillEditorTarget?

	var body: some View {
		NavigationStack {
			List {
				Section {
					ForEach(skills, id: \.id) { skill in
						Button {
							editorTarget = SkillEditorTarget(id: "edit-\(skill.id)", skill: skill)
						} label: {
							SkillRow(skill: skill)
						}
						.buttonStyle(.plain)
						.accessibilityHint(canEdit ? "Opens skill editor for \(skill.command)." : "Views \(skill.command).")
						.swipeActions(edge: .trailing) {
							if canEdit {
								Button("Delete", systemImage: "trash", role: .destructive) {
									Task { await delete(skill) }
								}
							}
						}
						.contextMenu {
							Button("Edit", systemImage: "pencil") {
								editorTarget = SkillEditorTarget(id: "edit-\(skill.id)", skill: skill)
							}
							if canEdit {
								Button("Delete", systemImage: "trash", role: .destructive) {
									Task { await delete(skill) }
								}
							}
						}
					}
				} header: {
					Text("Skills")
				} footer: {
					Text(
						"Reusable markdown workflows invocable with /slug in chat. Agents can author skills with save_skill; unused skills archive automatically after 90 days."
					)
				}
				if let loadError {
					Section {
						HareInlineErrorView(loadError) {
							Task { await load() }
						}
					}
				}
			}
			.overlay {
				if skills.isEmpty {
					if isLoading {
						ProgressView("Loading Skills…")
					} else if loadError == nil {
						ContentUnavailableView {
							Label("No Skills Yet", systemImage: "sparkles")
						} description: {
							Text("Ask this agent to save a reusable workflow, or create one here.")
						} actions: {
							if canEdit {
								Button("Add Skill", systemImage: "plus") {
									editorTarget = SkillEditorTarget(id: "new", skill: nil)
								}
							}
						}
					}
				}
			}
			.navigationTitle("Skills")
			#if os(iOS)
				.navigationBarTitleDisplayMode(.inline)
			#endif
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					Button("Done", systemImage: "xmark") { dismiss() }
						.labelStyle(.iconOnly)
						.accessibilityLabel("Done")
				}
				if canEdit {
					ToolbarItem(placement: .primaryAction) {
						Button("Add", systemImage: "plus") {
							editorTarget = SkillEditorTarget(id: "new", skill: nil)
						}
					}
				}
			}
			.sheet(item: $editorTarget) { target in
				SkillEditorSheet(
					orgID: orgID,
					agent: agent,
					canEdit: canEdit,
					existing: target.skill,
					onSaved: { Task { await load() } }
				)
			}
			.alert(
				"Couldn't Delete Skill",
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
		}
		.modifier(SingleButtonToolbarAdaptation(disablesVertical: !canEdit))
		#if os(macOS)
			.frame(minWidth: 460, minHeight: 420)
		#endif
	}

	@MainActor
	private func load() async {
		guard !isLoading else { return }
		isLoading = true
		defer { isLoading = false }
		do {
			skills = try await app.client.listAgentSkills(orgId: orgID, agentId: agent.id)
			loadError = nil
		} catch {
			loadError = error.localizedDescription
		}
	}

	@MainActor
	private func delete(_ skill: AgentSkill) async {
		do {
			_ = try await app.client.deleteAgentSkill(orgId: orgID, agentId: agent.id, slug: skill.slug)
			await load()
		} catch {
			actionError = error.localizedDescription
		}
	}
}

/// Applies `.duoDisablesVerticalToolbar()` only when the sheet has a single toolbar button.
private struct SingleButtonToolbarAdaptation: ViewModifier {
	let disablesVertical: Bool

	func body(content: Content) -> some View {
		if disablesVertical {
			content.duoDisablesVerticalToolbar()
		} else {
			content
		}
	}
}

private struct SkillEditorTarget: Identifiable {
	let id: String
	let skill: AgentSkill?
}

private struct SkillRow: View {
	let skill: AgentSkill

	var body: some View {
		VStack(alignment: .leading, spacing: HareSpacing.xs) {
			HStack(spacing: HareSpacing.xs) {
				Text(skill.command)
					.font(HareTypography.headline.monospaced())
				Spacer()
				HareBadge(
					skill.authoredBy == .agent ? "Agent-authored" : "Admin-authored",
					tone: skill.authoredBy == .agent ? .info : .neutral
				)
			}
			Text(skill.title)
				.font(HareTypography.subheadline.weight(.medium))
			if !skill.description.isEmpty {
				Text(skill.description)
					.font(HareTypography.caption)
					.foregroundStyle(.secondary)
					.lineLimit(2)
			}
		}
		.padding(.vertical, 2)
		.frame(maxWidth: .infinity, alignment: .leading)
		.contentShape(Rectangle())
	}
}

/// Creates a skill from `/slug` or updates the existing skill with that slug.
private struct SkillEditorSheet: View {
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
					VStack(alignment: .leading, spacing: 2) {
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
					TextEditor(text: $bodyText)
						.frame(minHeight: 120)
						.disabled(!canEdit || isSaving)
						.accessibilityIdentifier("skillBody")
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
					Button(canEdit ? "Cancel" : "Done", systemImage: "xmark") { dismiss() }
						.labelStyle(.iconOnly)
						.accessibilityLabel(canEdit ? "Cancel" : "Done")
						.disabled(isSaving)
				}
				if canEdit {
					ToolbarItem(placement: .confirmationAction) {
						Button("Save") { Task { await save() } }
							.disabled(!canSave)
					}
				}
			}
			.interactiveDismissDisabled(isSaving)
			.alert("Couldn't Save Skill", isPresented: $showsSaveError) {
				Button("OK", role: .cancel) {}
			} message: {
				Text(saveError ?? "")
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
	let lowered = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
	let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyz0123456789")
	return lowered.components(separatedBy: allowed.inverted)
		.filter { !$0.isEmpty }
		.joined(separator: "-")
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
