import HareKit
import HareUI
import SwiftUI

/// Sheet for customising an agent's mascot look: shape, colour, and personality.
/// Saves to `UserDefaultsPersonaChoiceStore` (device-only until the server definition supports `persona`).
struct PersonaCustomiseView: View {
	let agentID: Agent.ID
	let agentName: String
	@Environment(\.dismiss) private var dismiss

	@State private var choice: PersonaChoice
	@State private var previewState: PersonaState = .idle
	private let store: any PersonaChoiceStore

	init(agentID: Agent.ID, agentName: String, store: any PersonaChoiceStore = UserDefaultsPersonaChoiceStore()) {
		self.agentID = agentID
		self.agentName = agentName
		self.store = store
		_choice = State(initialValue: store.choice(for: agentID) ?? .automatic)
	}

	private var autoLook: PersonaLook {
		PersonaChoice.resolve(agentID: agentID)
	}

	private var currentLook: PersonaLook {
		PersonaChoice.resolve(choice: choice, agentID: agentID)
	}

	var body: some View {
		NavigationStack {
			Form {
				Section {
					VStack(spacing: HareSpacing.md) {
						PersonaGlyphView(look: currentLook, state: previewState, size: 140, label: agentName)
							.padding(.top, HareSpacing.sm)
						ScrollView(.horizontal, showsIndicators: false) {
							HStack(spacing: HareSpacing.xs) {
								ForEach(PersonaState.allCases, id: \.self) { state in
									Button(state.label) {
										previewState = state
									}
									.buttonStyle(.bordered)
									.tint(previewState == state ? HareColors.accent : HareColors.secondaryLabel)
									.font(HareTypography.caption)
									.controlSize(.small)
									.accessibilityAddTraits(previewState == state ? .isSelected : [])
								}
							}
							.padding(.horizontal, HareSpacing.xs)
						}
					}
					.frame(maxWidth: .infinity)
					.listRowBackground(Color.clear)
				}

				swatchSection(
					title: "Shape",
					autoLabel: "Auto (\(autoLook.shape.label))",
					selected: choice.shape,
					options: PersonaShape.allCases,
					optionLabel: { $0.label },
					swatchLook: { PersonaLook(shape: $0, color: currentLook.color, temperament: currentLook.temperament) },
					autoSwatchLook: PersonaLook(shape: autoLook.shape, color: currentLook.color, temperament: currentLook.temperament),
					onSelect: { value in choice.shape = value; store.setChoice(choice, for: agentID) }
				)

				swatchSection(
					title: "Colour",
					autoLabel: "Auto (\(autoLook.color.label))",
					selected: choice.color,
					options: PersonaColor.allCases,
					optionLabel: { $0.label },
					swatchLook: { PersonaLook(shape: currentLook.shape, color: $0, temperament: currentLook.temperament) },
					autoSwatchLook: PersonaLook(shape: currentLook.shape, color: autoLook.color, temperament: currentLook.temperament),
					onSelect: { value in choice.color = value; store.setChoice(choice, for: agentID) }
				)

				Section {
					swatchGrid(
						autoLabel: "Auto (\(autoLook.temperament.shortLabel))",
						selected: choice.temperament,
						options: PersonaTemperament.allCases,
						optionLabel: { $0.shortLabel },
						swatchLook: { PersonaLook(shape: currentLook.shape, color: currentLook.color, temperament: $0) },
						autoSwatchLook: PersonaLook(shape: currentLook.shape, color: currentLook.color, temperament: autoLook.temperament),
						onSelect: { value in choice.temperament = value; store.setChoice(choice, for: agentID) }
					)
				} header: {
					Text("Personality")
				} footer: {
					Text("Saved on this device.")
						.font(HareTypography.footnote)
						.foregroundStyle(HareColors.secondaryLabel)
				}
			}
			.formStyle(.grouped)
			.navigationTitle("Appearance")
			#if os(iOS)
			.navigationBarTitleDisplayMode(.inline)
			#endif
			.toolbar {
				ToolbarItem(placement: .confirmationAction) {
					Button("Done") { dismiss() }
				}
			}
		}
	}

	private func swatchSection<T: Hashable>(
		title: String,
		autoLabel: String,
		selected: T?,
		options: [T],
		optionLabel: @escaping (T) -> String,
		swatchLook: @escaping (T) -> PersonaLook,
		autoSwatchLook: PersonaLook,
		onSelect: @escaping (T?) -> Void
	) -> some View {
		Section(title) {
			swatchGrid(
				autoLabel: autoLabel,
				selected: selected,
				options: options,
				optionLabel: optionLabel,
				swatchLook: swatchLook,
				autoSwatchLook: autoSwatchLook,
				onSelect: onSelect
			)
		}
	}

	private func swatchGrid<T: Hashable>(
		autoLabel: String,
		selected: T?,
		options: [T],
		optionLabel: @escaping (T) -> String,
		swatchLook: @escaping (T) -> PersonaLook,
		autoSwatchLook: PersonaLook,
		onSelect: @escaping (T?) -> Void
	) -> some View {
		LazyVGrid(columns: [GridItem(.adaptive(minimum: 72), spacing: HareSpacing.xs)], spacing: HareSpacing.xs) {
			swatchButton(
				title: "Auto",
				accessibilityText: autoLabel,
				look: autoSwatchLook,
				isSelected: selected == nil
			) {
				onSelect(nil)
			}
			ForEach(options, id: \.self) { option in
				let label = optionLabel(option)
				swatchButton(
					title: label,
					accessibilityText: label,
					look: swatchLook(option),
					isSelected: selected == option
				) {
					onSelect(option)
				}
			}
		}
		.padding(.vertical, HareSpacing.xs)
	}

	private func swatchButton(
		title: String,
		accessibilityText: String,
		look: PersonaLook,
		isSelected: Bool,
		action: @escaping () -> Void
	) -> some View {
		Button(action: action) {
			VStack(spacing: HareSpacing.xs) {
				PersonaGlyphView(look: look, state: .idle, size: 36)
				Text(title)
					.font(HareTypography.caption)
					.lineLimit(1)
					.foregroundStyle(isSelected ? HareColors.label : HareColors.secondaryLabel)
			}
			.frame(maxWidth: .infinity, minHeight: 68)
			.padding(.vertical, HareSpacing.xs)
			.background(
				RoundedRectangle(cornerRadius: HareRadius.md, style: .continuous)
					.fill(isSelected ? HareColors.secondaryBackground : Color.clear)
			)
			.overlay(
				RoundedRectangle(cornerRadius: HareRadius.md, style: .continuous)
					.stroke(isSelected ? HareColors.accent : HareColors.separator.opacity(0.4), lineWidth: isSelected ? 2 : 1)
			)
			.contentShape(RoundedRectangle(cornerRadius: HareRadius.md, style: .continuous))
		}
		.buttonStyle(.plain)
		.accessibilityLabel(accessibilityText)
		.accessibilityAddTraits(isSelected ? .isSelected : [])
	}
}
