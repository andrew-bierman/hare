import HareKit
import HareUI
import SwiftUI

/// Manages an agent's reusable `/slug` markdown skills: list active skills, create or update one, and delete.
struct SkillsSheet: View {
	private enum AuthorFilter: String, CaseIterable, Identifiable {
		case all = "All"
		case agent = "Agent"
		case admin = "Admin"
		var id: String { rawValue }
	}

	let orgID: Org.ID
	let agent: Agent
	let canEdit: Bool
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@State private var skills: [AgentSkill] = []
	@State private var searchQuery = ""
	@State private var authorFilter: AuthorFilter = .all
	@State private var isLoading = false
	@State private var loadError: String?
	@State private var actionError: String?
	@State private var editorTarget: SkillEditorTarget?
	@State private var copyFeedbackCount = 0
	@State private var deleteFeedbackCount = 0

	private var summary: SkillsSummary {
		SkillsSummary(skills: skills)
	}

	private var filteredSkills: [AgentSkill] {
		let query = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
		return skills.filter { skill in
			switch authorFilter {
			case .all:
				break
			case .agent:
				guard skill.authoredBy == .agent else { return false }
			case .admin:
				guard skill.authoredBy != .agent else { return false }
			}
			guard !query.isEmpty else { return true }
			return skill.command.localizedStandardContains(query)
				|| skill.slug.localizedStandardContains(query)
				|| skill.title.localizedStandardContains(query)
				|| skill.description.localizedStandardContains(query)
		}
	}

	var body: some View {
		NavigationStack {
			List {
				if !skills.isEmpty {
					Section {
						SkillsSummaryCard(summary: summary)
							.equatable()
							.listRowInsets(EdgeInsets(top: HareSpacing.xs, leading: 0, bottom: HareSpacing.xs, trailing: 0))
							.listRowBackground(Color.clear)
					}
				}
				Section {
					if skills.count > 1 {
						Picker("Author", selection: $authorFilter) {
							ForEach(AuthorFilter.allCases) { filter in
								Text(filter.rawValue).tag(filter)
							}
						}
						.pickerStyle(.segmented)
						.accessibilityLabel("Filter skills by author")
					}
					if skills.isEmpty && isLoading {
						ForEach(0..<3, id: \.self) { _ in
							HareSkeletonPlaceholder {
								VStack(alignment: .leading, spacing: HareSpacing.xs) {
									Text("/skill-name")
										.font(HareTypography.headline.monospaced())
									Text("Reusable agent skill description")
										.font(HareTypography.caption)
								}
								.padding(.vertical, HareSpacing.xs)
							}
						}
					} else if !skills.isEmpty && filteredSkills.isEmpty {
						VStack(alignment: .leading, spacing: HareSpacing.sm) {
							Text("No skills match the current filter.")
								.font(HareTypography.callout)
								.foregroundStyle(.secondary)
							Button("Clear Filters") {
								searchQuery = ""
								authorFilter = .all
							}
							.buttonStyle(.borderless)
						}
						.padding(.vertical, HareSpacing.xs)
					} else {
						ForEach(filteredSkills, id: \.id) { skill in
							Button {
								editorTarget = SkillEditorTarget(id: "edit-\(skill.id)", skill: skill)
							} label: {
								SkillRow(skill: skill)
									.equatable()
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
								Button("Copy Command", systemImage: "doc.on.doc") {
									Pasteboard.copy(skill.command)
									copyFeedbackCount += 1
								}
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
			.searchable(text: $searchQuery, prompt: "Search skills")
			.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
			.frame(maxWidth: .infinity)
			.refreshable { await load() }
			.overlay {
				if skills.isEmpty && !isLoading && loadError == nil {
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
			.navigationTitle("Skills")
			#if os(iOS)
				.navigationBarTitleDisplayMode(.inline)
			#endif
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					HareDismissButton { dismiss() }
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
			.hareSensoryFeedback(.selection, trigger: authorFilter)
			.hareSensoryFeedback(.selection, trigger: copyFeedbackCount)
			.hareSensoryFeedback(.success, trigger: deleteFeedbackCount)
			.sensoryFeedback(.error, trigger: actionError) { _, error in
				error != nil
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
			deleteFeedbackCount += 1
			await load()
		} catch {
			actionError = error.localizedDescription
		}
	}
}

private struct SkillsSummary: Equatable {
	let total: Int
	let agentAuthored: Int
	let adminAuthored: Int

	init(skills: [AgentSkill]) {
		self.total = skills.count
		var agentCount = 0
		for skill in skills where skill.authoredBy == .agent {
			agentCount += 1
		}
		self.agentAuthored = agentCount
		self.adminAuthored = skills.count - agentCount
	}
}

private struct SkillsSummaryCard: View, Equatable {
	let summary: SkillsSummary

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.summary == rhs.summary
	}

	var body: some View {
		HStack(spacing: HareSpacing.sm) {
			Image(systemName: "sparkles")
				.foregroundStyle(HareColors.accent)
				.accessibilityHidden(true)
			Text("\(summary.total) \(summary.total == 1 ? "skill" : "skills")")
				.font(HareTypography.subheadline.weight(.medium))
				.monospacedDigit()
			Spacer(minLength: HareSpacing.xs)
			if summary.agentAuthored > 0 {
				HareBadge("\(summary.agentAuthored) agent", tone: .info)
			}
			if summary.adminAuthored > 0 {
				HareBadge("\(summary.adminAuthored) admin", tone: .neutral)
			}
		}
		.padding(.horizontal, HareSpacing.md)
		.padding(.vertical, HareSpacing.sm)
		.hareGlassSurface(style: .regular, cornerRadius: HareRadius.md)
		.overlay(
			RoundedRectangle(cornerRadius: HareRadius.md, style: .continuous)
				.strokeBorder(HareColors.separator.opacity(0.3))
		)
		.accessibilityElement(children: .combine)
	}
}

/// Applies `.duoDisablesVerticalToolbar()` only when the sheet has a single toolbar button.
struct SingleButtonToolbarAdaptation: ViewModifier {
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

private struct SkillRow: View, Equatable {
	let skill: AgentSkill

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.skill == rhs.skill
	}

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
		.padding(.vertical, HareSpacing.xxs)
		.frame(maxWidth: .infinity, alignment: .leading)
		.contentShape(Rectangle())
	}
}
