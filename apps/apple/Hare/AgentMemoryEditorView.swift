import Accessibility
import HareKit
import HareUI
import SwiftUI

/// Shared memory editor with live token budget meter, near/over-limit guidance, Revert, Clear, and Save.
/// Used by both `AgentSettingsView`'s `MemorySheet` and `ChatContextSheet`.
struct AgentMemoryEditorForm: View {
	private enum EditorMode: String, CaseIterable, Identifiable {
		case edit = "Edit"
		case cards = "Cards"
		var id: String { rawValue }
	}

	let session: ChatSession?
	let enabled: Bool
	let maxTokens: Int?
	let showsToolbarSave: Bool
	@Binding var isDirty: Bool
	@Binding var isSaving: Bool
	@State private var text: String?
	@State private var draft = ""
	@State private var mode: EditorMode = .edit
	@State private var error: String?
	@State private var saveCount = 0
	@State private var copyCount = 0

	init(
		session: ChatSession?,
		enabled: Bool = true,
		maxTokens: Int? = nil,
		showsToolbarSave: Bool = false,
		isDirty: Binding<Bool> = .constant(false),
		isSaving: Binding<Bool> = .constant(false)
	) {
		self.session = session
		self.enabled = enabled
		self.maxTokens = maxTokens
		self.showsToolbarSave = showsToolbarSave
		self._isDirty = isDirty
		self._isSaving = isSaving
	}

	private var budget: MemoryBudget {
		MemoryBudget.state(for: draft, maxTokens: maxTokens)
	}

	private var canSave: Bool {
		enabled && text != nil && draft != text && !isSaving
	}

	private var budgetTint: Color {
		switch budget.status {
		case .ok: .accentColor
		case .near: .orange
		case .over: .red
		}
	}

	var body: some View {
		Form {
			Section {
				if !enabled {
					Text("Memory is off for this agent.").foregroundStyle(.secondary)
				} else if session == nil {
					Text("Open a chat with this agent to see your memory.").foregroundStyle(.secondary)
				} else if text != nil {
					budgetSummary
					if !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
						Picker("Memory View", selection: $mode) {
							ForEach(EditorMode.allCases) { option in
								Text(option.rawValue).tag(option)
							}
						}
						.pickerStyle(.segmented)
						.accessibilityLabel("Memory view mode")
						.accessibilityIdentifier("memoryViewModePicker")
					}
					if mode == .cards, !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
						HareAIMemoryList(
							title: "Saved Memories",
							entries: HareMemoryParser.parse(draft),
							onEdit: { _ in mode = .edit },
							onForget: isSaving ? nil : { entry in
								draft = HareMemoryParser.removing(lineIndex: entry.lineIndex, from: draft)
							}
						)
						.equatable()
						.listRowInsets(EdgeInsets(top: HareSpacing.xs, leading: 0, bottom: HareSpacing.xs, trailing: 0))
					} else {
						TextField("Memory", text: $draft, prompt: Text("Nothing yet."), axis: .vertical)
							.lineLimit(6...20)
							.disabled(isSaving)
							.accessibilityIdentifier("memoryEditor")
					}
					actionRow
				} else if error == nil {
					HareSkeletonPlaceholder(isLoading: true) {
						VStack(alignment: .leading, spacing: HareSpacing.sm) {
							Text("Token Budget")
								.font(HareTypography.caption)
							Text("Loading your saved agent memory across conversations.")
								.font(HareTypography.body)
						}
					}
					.accessibilityLabel("Loading memory")
				}
				if let error {
					HareInlineErrorView(error)
				}
			} header: {
				Text("Memory")
			} footer: {
				Text("What this agent keeps about you across conversations. Only you see it. Edits reach the agent with your next message.")
			}
		}
		.formStyle(.grouped)
		.toolbar {
			if showsToolbarSave {
				ToolbarItem(placement: .confirmationAction) {
					Button(isSaving ? "Saving..." : "Save") {
						Task { await save() }
					}
					.disabled(!canSave)
					.keyboardShortcut("s")
					.accessibilityHint("Saves your updated memory for this agent.")
					.accessibilityIdentifier("memorySaveButton")
				}
			}
		}
		.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
		.frame(maxWidth: .infinity)
		.task(id: enabled) {
			guard enabled, text == nil, let session else { return }
			do {
				let memory = try await session.call("getMemory").string ?? ""
				text = memory
				draft = memory
			} catch {
				self.error = error.localizedDescription
			}
		}
		.onChange(of: draft) { _, _ in
			isDirty = canSave
		}
		.onChange(of: text) { _, _ in
			isDirty = canSave
		}
		.onChange(of: budget.status) { previous, current in
			guard text != nil, previous != current else { return }
			switch current {
			case .ok:
				break
			case .near:
				AccessibilityNotification.Announcement("Memory is approaching its token budget.").post()
			case .over:
				AccessibilityNotification.Announcement(
					"Memory is over budget by \(budget.overByTokens) tokens."
				).post()
			}
		}
		.hareSensoryFeedback(.selection, trigger: mode)
		.hareSensoryFeedback(.success, trigger: saveCount)
		.hareSensoryFeedback(.success, trigger: copyCount)
		.hareSensoryFeedback(.warning, trigger: budget.status)
		.sensoryFeedback(.error, trigger: error) { _, value in
			value != nil
		}
	}

	@ViewBuilder
	private var budgetSummary: some View {
		VStack(alignment: .leading, spacing: HareSpacing.xs) {
			HStack {
				Text("Token Budget")
					.font(HareTypography.caption)
					.foregroundStyle(.secondary)
				Spacer()
				Text("~\(budget.estimatedTokens.formatted()) / \(budget.maxTokens.formatted()) (\(budget.percent)%)")
					.font(HareTypography.caption.monospacedDigit())
					.foregroundStyle(budget.status == .ok ? Color.secondary : budgetTint)
			}
			ProgressView(value: budget.ratio)
				.tint(budgetTint)
				.accessibilityLabel("Memory token budget")
				.accessibilityValue("\(budget.percent) percent, \(budget.estimatedTokens) of \(budget.maxTokens) tokens")
			if budget.status == .near {
				Text("Approaching token budget. Consider trimming older notes so important facts stay in context.")
					.font(HareTypography.caption)
					.foregroundStyle(.orange)
			} else if budget.status == .over {
				Text("Over budget by \(budget.overByTokens.formatted()) tokens. Saving may exceed the agent's memory limit.")
					.font(HareTypography.caption)
					.foregroundStyle(.red)
			}
		}
		.padding(.vertical, HareSpacing.xs)
	}

	private var actionRow: some View {
		HStack(spacing: HareSpacing.sm) {
			Button("Revert") {
				if let text { draft = text }
			}
			.disabled(draft == text || isSaving)
			.accessibilityHint("Discards unsaved memory edits.")
			.accessibilityIdentifier("memoryRevertButton")

			Button("Clear", role: .destructive) {
				draft = ""
			}
			.disabled(draft.isEmpty || isSaving)
			.accessibilityHint("Clears the memory draft.")
			.accessibilityIdentifier("memoryClearButton")

			Spacer()

			if !draft.isEmpty {
				Button("Copy", systemImage: "doc.on.doc") {
					Pasteboard.copy(draft)
					copyCount += 1
				}
				.labelStyle(.iconOnly)
				.accessibilityLabel("Copy memory")
				.accessibilityHint("Copies your memory draft to the clipboard.")
				.accessibilityIdentifier("memoryCopyButton")

				ShareLink(item: draft) {
					Label("Share", systemImage: "square.and.arrow.up")
						.labelStyle(.iconOnly)
				}
				.accessibilityLabel("Share memory")
				.accessibilityIdentifier("memoryShareButton")
			}

			if !showsToolbarSave {
				Button(isSaving ? "Saving..." : "Save") {
					Task { await save() }
				}
				.buttonStyle(.borderedProminent)
				.disabled(!canSave)
				.keyboardShortcut("s")
				.accessibilityHint("Saves your updated memory for this agent.")
				.accessibilityIdentifier("memorySaveButton")
			}
		}
	}

	private func save() async {
		isSaving = true
		defer { isSaving = false }
		do {
			let saved = try await session?.call("setMemory", [.string(draft)])
			let updated = saved?.string ?? draft
			text = updated
			draft = updated
			error = nil
			saveCount += 1
			AccessibilityNotification.Announcement("Memory saved.").post()
		} catch {
			self.error = error.localizedDescription
		}
	}
}
