import HareKit
import HareUI
import SwiftUI

/// The active agent whose `/slug` skills the composer should autocomplete.
struct SkillAutocompleteAgentKey: EnvironmentKey {
	static let defaultValue: Agent.ID? = nil
}

extension EnvironmentValues {
	var skillAutocompleteAgentID: Agent.ID? {
		get { self[SkillAutocompleteAgentKey.self] }
		set { self[SkillAutocompleteAgentKey.self] = newValue }
	}
}

/// Inline suggestion list shown above the composer while typing a `/slug` skill token.
struct SkillAutocompleteMenu: View {
	let skills: [AgentSkill]
	let activeIndex: Int
	let onSelect: (AgentSkill) -> Void
	@ScaledMetric(relativeTo: .caption) private var maxHeight: CGFloat = 200
	@State private var rowsHeight: CGFloat = 0
	@Environment(\.accessibilityReduceMotion) private var reduceMotion

	var body: some View {
		ScrollViewReader { proxy in
			ScrollView {
				VStack(alignment: .leading, spacing: HareSpacing.xxs) {
					ForEach(Array(skills.enumerated()), id: \.element.id) { index, skill in
						Button {
							onSelect(skill)
						} label: {
							SkillAutocompleteRow(
								skill: skill,
								isActive: index == activeIndex
							)
							.equatable()
						}
						.buttonStyle(.plain)
						.id(skill.id)
						.accessibilityLabel("\(skill.command), \(skill.title)")
						.accessibilityValue(skill.description)
						.accessibilityHint("Inserts \(skill.command) into the message")
						.accessibilityAddTraits(index == activeIndex ? [.isSelected] : [])
						.accessibilityIdentifier("skillSlashOption-\(skill.slug)")
					}
				}
				.padding(HareSpacing.xs)
				.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { rowsHeight = $0 }
			}
			.onChange(of: activeIndex) { _, index in
				guard skills.indices.contains(index) else { return }
				withAnimation(HareMotion.animation(.easeInOut(duration: 0.12), reduceMotion: reduceMotion)) {
					proxy.scrollTo(skills[index].id, anchor: .center)
				}
			}
		}
		.scrollBounceBehavior(.basedOnSize)
		// As tall as its rows, up to about four of them; then it scrolls.
		.frame(height: min(rowsHeight, maxHeight, 320))
		.hareGlassSurface(cornerRadius: HareRadius.lg)
		.hareSensoryFeedback(.selection, trigger: activeIndex)
		.accessibilityElement(children: .contain)
		.accessibilityLabel("Saved skills")
	}
}

private struct SkillAutocompleteRow: View, Equatable {
	let skill: AgentSkill
	let isActive: Bool

	nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.skill == rhs.skill
			&& lhs.isActive == rhs.isActive
	}

	var body: some View {
		VStack(alignment: .leading, spacing: HareSpacing.xxs) {
			Text("\(Text(skill.command).font(HareTypography.subheadline.monospaced().weight(.semibold)))  \(skill.title)")
				.font(HareTypography.subheadline)
			if !skill.description.isEmpty {
				Text(skill.description)
					.font(HareTypography.caption)
					.foregroundStyle(.secondary)
					.lineLimit(2)
			}
		}
		.padding(.horizontal, HareSpacing.sm)
		.padding(.vertical, HareSpacing.xs)
		.frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
		.background(isActive ? AnyShapeStyle(.fill.secondary) : AnyShapeStyle(.clear), in: .rect(cornerRadius: HareRadius.md))
		.contentShape(Rectangle())
	}
}
