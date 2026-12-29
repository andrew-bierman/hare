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
	@ScaledMetric(relativeTo: .caption) private var rowHeight: CGFloat = 46
	@Environment(\.accessibilityReduceMotion) private var reduceMotion

	private var menuHeight: CGFloat {
		min(CGFloat(min(skills.count, 4)) * rowHeight + 8, 220)
	}

	var body: some View {
		ScrollViewReader { proxy in
			ScrollView {
				VStack(alignment: .leading, spacing: HareSpacing.xxs) {
					ForEach(Array(skills.enumerated()), id: \.element.id) { index, skill in
						Button {
							onSelect(skill)
						} label: {
							row(skill, isActive: index == activeIndex)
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
			}
			.onChange(of: activeIndex) { _, index in
				guard skills.indices.contains(index) else { return }
				withAnimation(HareMotion.animation(.easeInOut(duration: 0.12), reduceMotion: reduceMotion)) {
					proxy.scrollTo(skills[index].id, anchor: .center)
				}
			}
		}
		.frame(maxWidth: .infinity)
		.frame(height: menuHeight)
		.background(.background, in: RoundedRectangle(cornerRadius: HareRadius.lg, style: .continuous))
		.overlay(
			RoundedRectangle(cornerRadius: HareRadius.lg, style: .continuous)
				.strokeBorder(HareColors.separator.opacity(0.45), lineWidth: 1)
		)
		.accessibilityElement(children: .contain)
		.accessibilityLabel("Saved skills")
	}

	private func row(_ skill: AgentSkill, isActive: Bool) -> some View {
		VStack(alignment: .leading, spacing: HareSpacing.xxs) {
			HStack(alignment: .firstTextBaseline, spacing: HareSpacing.sm) {
				Text(skill.command)
					.font(HareTypography.caption.monospaced().weight(.semibold))
				Text(skill.title)
					.font(HareTypography.caption.weight(.medium))
					.lineLimit(1)
				Spacer(minLength: 0)
			}
			if !skill.description.isEmpty {
				Text(skill.description)
					.font(.caption2)
					.foregroundStyle(.secondary)
					.lineLimit(1)
			}
		}
		.padding(.horizontal, HareSpacing.sm)
		.padding(.vertical, HareSpacing.xs)
		.frame(maxWidth: .infinity, minHeight: rowHeight, alignment: .leading)
		.background(
			isActive ? HareColors.accent.opacity(0.15) : Color.clear,
			in: RoundedRectangle(cornerRadius: HareRadius.md, style: .continuous)
		)
		.contentShape(Rectangle())
	}
}
