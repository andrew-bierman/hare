import HareKit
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

	private var menuHeight: CGFloat {
		min(CGFloat(min(skills.count, 4)) * rowHeight + 8, 220)
	}

	var body: some View {
		ScrollViewReader { proxy in
			ScrollView {
				VStack(alignment: .leading, spacing: 2) {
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
						.accessibilityAddTraits(index == activeIndex ? [.isSelected] : [])
						.accessibilityIdentifier("skillSlashOption-\(skill.slug)")
					}
				}
				.padding(4)
			}
			.onChange(of: activeIndex) { _, index in
				guard skills.indices.contains(index) else { return }
				withAnimation(.easeInOut(duration: 0.12)) {
					proxy.scrollTo(skills[index].id, anchor: .center)
				}
			}
		}
		.frame(maxWidth: .infinity)
		.frame(height: menuHeight)
		.background(.background, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
		.overlay(
			RoundedRectangle(cornerRadius: 14, style: .continuous)
				.strokeBorder(Color.secondary.opacity(0.2), lineWidth: 1)
		)
		.accessibilityElement(children: .contain)
		.accessibilityLabel("Saved skills")
	}

	private func row(_ skill: AgentSkill, isActive: Bool) -> some View {
		VStack(alignment: .leading, spacing: 2) {
			HStack(alignment: .firstTextBaseline, spacing: 8) {
				Text(skill.command)
					.font(.caption.monospaced().weight(.semibold))
				Text(skill.title)
					.font(.caption.weight(.medium))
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
		.padding(.horizontal, 8)
		.padding(.vertical, 6)
		.frame(maxWidth: .infinity, minHeight: rowHeight, alignment: .leading)
		.background(
			isActive ? Color.accentColor.opacity(0.15) : Color.clear,
			in: RoundedRectangle(cornerRadius: 10, style: .continuous)
		)
		.contentShape(Rectangle())
	}
}
